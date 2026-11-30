import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureSnapshot } from '$lib/server/monitor/testing';
import { sample, vitals } from '$lib/server/soundings/testing';
import { DEFAULT_SOUNDINGS_SETTINGS, SOUNDINGS_SCHEMA, type SoundingsView } from '$lib/soundings';

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'token', features: { soundings: true } },
		url: new URL('http://127.0.0.1:4310/health')
	}
}));

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(async () => {}) }));

const { default: Page } = await import('./+page.svelte');

const view = (over: Partial<SoundingsView> = {}): SoundingsView => ({
	schema: SOUNDINGS_SCHEMA,
	enabled: true,
	settings: { ...DEFAULT_SOUNDINGS_SETTINGS },
	machine: sample(),
	vitals: vitals(),
	findings: [],
	cleared: [],
	muted: [],
	reports: [],
	signals: [],
	scanning: false,
	writing: false,
	problem: null,
	nextScanAt: null,
	...over
});

let app: ReturnType<typeof mount> | null = null;

async function show(v: SoundingsView) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) =>
			url === '/api/soundings/monitor'
				? new Response(JSON.stringify(fixtureSnapshot()))
				: new Response(JSON.stringify(v))
		)
	);
	app = mount(Page, { target: document.body, props: { data: { view: v } } as never });
	await vi.waitFor(() => expect(document.querySelector('[data-session]')).not.toBeNull());
	flushSync();
}

const posted = () =>
	(fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
		.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
		.map(([url, init]) => [url, JSON.parse(String((init as RequestInit).body))]);

beforeEach(() => {
	document.body.innerHTML = '';
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	vi.unstubAllGlobals();
});

const heading = (id: string) => document.getElementById(id)!;
const before = (a: Element, b: Element) =>
	Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('the Health page with the Monitor', () => {
	it('opens with the readings at a glance, then what is running now, then Soundings’ sections', async () => {
		await show(view());
		const glance = document.querySelector('[data-glance]')!;
		expect(before(glance, heading('monitor-title'))).toBe(true);
		const order = [
			'monitor-title',
			'findings-title',
			'report-title',
			'machine-title',
			'self-title',
			'history-title',
			'settings-title'
		].map(heading);
		for (const h of order) expect(h, h?.id).not.toBeNull();
		for (let i = 1; i < order.length; i++) expect(before(order[i - 1], order[i])).toBe(true);
		expect(document.querySelector('h1')!.textContent).toBe('Health');
		// One page: the Monitor is part of it, not a second page or a link to one.
		expect(document.querySelector('a[href*="monitor"]')).toBeNull();
		expect(heading('monitor-title').textContent).toBe('Running now');
		// Its own section in the menu now, not a tab in the Logbook's row.
		expect(document.querySelector('nav[aria-label="Logbook"]')).toBeNull();
	});

	it('reads overall health, load, memory and the agents running at a glance', async () => {
		const m = sample();
		await show(
			view({
				machine: { ...m, cpus: 8, load: [2.5, 2, 1.5] },
				findings: [
					{
						id: 'low-disk:/',
						rule: 'low-disk',
						severity: 'warning',
						subject: '/',
						title: 'The disk at / is nearly full',
						detail: '5% free.',
						firstSeen: new Date().toISOString(),
						lastSeen: new Date().toISOString(),
						closedAt: null,
						proposal: null
					}
				]
			})
		);
		const tile = (name: string) => document.querySelector(`[data-glance-${name}]`)!.textContent!;
		expect(tile('overall')).toContain('1 to look at');
		expect(tile('load')).toContain('2.5');
		expect(tile('load')).toContain('on 8 cores');
		expect(tile('memory')).toMatch(/Normal|Under pressure|Critical/);
		await vi.waitFor(() => expect(tile('running')).toMatch(/\d+ of \d+/));
		expect(tile('running')).toContain('second mate');
	});

	it('says when Soundings is off, keeps Running now, and turns it back on from the page', async () => {
		await show(view({ enabled: false, machine: null }));
		expect(document.querySelector('[data-glance-overall]')!.textContent).toContain('Not watched');
		expect(heading('monitor-title')).not.toBeNull();
		expect(document.getElementById('findings-title')).toBeNull();
		const buttons = [...document.querySelectorAll('button')];
		expect(buttons.map((b) => b.textContent!.trim())).not.toContain('Sound now');
		buttons.find((b) => b.textContent!.trim() === 'Turn on Soundings')!.click();
		await vi.waitFor(() =>
			expect(posted()).toEqual([['/api/features', { feature: 'soundings', enabled: true }]])
		);
	});

	it('keeps Soundings’ own controls and status where they were', async () => {
		await show(view());
		const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent!.trim());
		expect(buttons).toContain('Sound now');
		expect(buttons).toContain('Write a report');
		expect(document.querySelector('[data-glance-overall]')!.textContent).toContain('All quiet');
		expect(document.body.textContent).toContain('Load (1, 5, 15 min)');
	});

	it('flags long-running programs by the setting saved with the others', async () => {
		await show(view());
		expect(document.querySelector('[data-monitor]')!.textContent).toContain('long-running');
		unmount(app!);
		document.body.innerHTML = '';
		await show(view({ settings: { ...DEFAULT_SOUNDINGS_SETTINGS, longRunningMinutes: 525_600 } }));
		expect(document.querySelector('[data-monitor]')!.textContent).not.toContain('long-running');
	});

	it('offers the threshold among the settings, at an hour by default', async () => {
		await show(view());
		const input = [...document.querySelectorAll<HTMLInputElement>('input[type="number"]')].find(
			(i) => i.closest('label')!.textContent!.includes('long-running over')
		)!;
		expect(input.value).toBe('60');
		expect(input.placeholder).toBe('60');
	});
});
