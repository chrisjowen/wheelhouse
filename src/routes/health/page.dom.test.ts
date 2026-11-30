import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureSnapshot } from '$lib/server/monitor/testing';
import { sample, vitals } from '$lib/server/soundings/testing';
import { DEFAULT_SOUNDINGS_SETTINGS, SOUNDINGS_SCHEMA, type SoundingsView } from '$lib/soundings';

const nav = vi.hoisted(() => ({
	page: {
		data: { sessionToken: 'token', features: { soundings: true } },
		url: new URL('http://127.0.0.1:4310/health'),
		state: {}
	},
	replaceState: vi.fn()
}));
vi.mock('$app/state', () => ({ page: nav.page }));
vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn(async () => {}),
	replaceState: nav.replaceState
}));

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

async function show(v: SoundingsView, tab = '') {
	nav.page.url = new URL(`http://127.0.0.1:4310/health${tab ? `?tab=${tab}` : ''}`);
	nav.replaceState.mockClear();
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) =>
			url === '/api/soundings/monitor'
				? new Response(JSON.stringify(fixtureSnapshot()))
				: new Response(JSON.stringify(v))
		)
	);
	app = mount(Page, { target: document.body, props: { data: { view: v } } as never });
	// The Monitor reads once for every tab; wait until what the tab shows has it.
	const ready: Record<string, () => unknown> = {
		'': () =>
			expect(document.querySelector('[data-glance-running]')!.textContent).toMatch(/\d+ of \d+/),
		running: () => expect(document.querySelector('[data-session]')).not.toBeNull(),
		processes: () => expect(document.querySelector('[data-process]')).not.toBeNull(),
		findings: () =>
			expect(
				(fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some(
					([url]) => url === '/api/soundings/monitor'
				)
			).toBe(true)
	};
	await vi.waitFor(ready[tab]);
	flushSync();
}

const tabs = () =>
	[...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map((t) => ({
		label: t.textContent!.replace(/\d+$/, '').trim(),
		selected: t.getAttribute('aria-selected') === 'true'
	}));
const openTab = (label: string) => {
	[...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
		.find((t) => t.textContent!.startsWith(label))!
		.click();
	flushSync();
};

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

describe('the Health page', () => {
	it('opens on the Overview: the readings at a glance and what needs attention, nothing more', async () => {
		await show(view());
		expect(tabs()).toEqual([
			{ label: 'Overview', selected: true },
			{ label: 'Running now', selected: false },
			{ label: 'Processes', selected: false },
			{ label: 'Findings', selected: false }
		]);
		expect(document.querySelector('h1')!.textContent).toBe('Health');
		expect(document.querySelector('[data-glance]')).not.toBeNull();
		expect(heading('attention-title').textContent).toBe('Needs attention');
		// The other tabs' detail is not on it.
		for (const sel of ['[data-monitor]', '[data-top]', '#findings-title', '#machine-title'])
			expect(document.querySelector(sel), sel).toBeNull();
		// The fixture's agent windows without Claude, and its long-running programs, want a look.
		const attention = document.querySelector('[aria-labelledby="attention-title"]')!.textContent!;
		expect(attention).toMatch(/no Claude|window dead/);
		expect(attention).toMatch(/programs? Claude started ha(s|ve) run longer than 1 hour/);
		// Its own section in the menu now, not a tab in the Logbook's row.
		expect(document.querySelector('nav[aria-label="Logbook"]')).toBeNull();
	});

	it('opens a tab from the address, and keeps the tab picked in it', async () => {
		await show(view(), 'processes');
		expect(tabs().find((t) => t.selected)!.label).toBe('Processes');
		expect(document.querySelector('[data-top]')).not.toBeNull();
		openTab('Running now');
		expect(document.querySelector('[data-monitor]')).not.toBeNull();
		expect(heading('monitor-title').textContent).toBe('Running now');
		expect(String(nav.replaceState.mock.calls.at(-1)![0])).toMatch(/\?tab=running$/);
		openTab('Overview');
		expect(String(nav.replaceState.mock.calls.at(-1)![0])).not.toContain('tab=');
		// An attention item opens the tab it is about.
		[...document.querySelectorAll<HTMLButtonElement>('[aria-labelledby="attention-title"] button')]
			.find((b) => b.textContent!.includes('Running now'))!
			.click();
		flushSync();
		expect(tabs().find((t) => t.selected)!.label).toBe('Running now');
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
		expect(tile('running')).toContain('second mate');
		expect(document.querySelector('[aria-labelledby="attention-title"]')!.textContent).toContain(
			'The disk at / is nearly full'
		);
		expect(tabs().find((t) => t.label === 'Findings')).toBeTruthy();
	});

	it('lists the busiest processes on Processes, by CPU or by memory, with the hogs flagged', async () => {
		await show(view({ settings: { ...DEFAULT_SOUNDINGS_SETTINGS, cpuPercent: 80 } }), 'processes');
		const names = () =>
			[...document.querySelectorAll('[data-process]')].map((li) => li.getAttribute('data-process'));
		// node --test (605) uses 88% of a core: first by CPU, and over this threshold.
		expect(names()[0]).toBe('605');
		expect(document.querySelector('[data-process="605"]')!.textContent).toContain('CPU hog');
		[...document.querySelectorAll('button')].find((b) => b.textContent === 'By memory')!.click();
		flushSync();
		expect(names()[0]).toBe('502');
		// This computer and Wheelhouse itself sit under them.
		expect(heading('machine-title')).not.toBeNull();
		expect(heading('self-title')).not.toBeNull();
		expect(document.body.textContent).toContain('Load (1, 5, 15 min)');
		// Masked, like everything the Monitor shows.
		expect(document.body.textContent).not.toContain('abc123secret');
	});

	it('keeps Soundings’ findings, report, history and settings on Findings, in that order', async () => {
		await show(view(), 'findings');
		const order = ['findings-title', 'report-title', 'history-title', 'settings-title'].map(
			heading
		);
		for (const h of order) expect(h, h?.id).not.toBeNull();
		for (let i = 1; i < order.length; i++) expect(before(order[i - 1], order[i])).toBe(true);
		const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent!.trim());
		expect(buttons).toContain('Sound now');
		expect(buttons).toContain('Write a report');
	});

	it('says when Soundings is off, keeps Running now, and turns it back on from the page', async () => {
		await show(view({ enabled: false, machine: null }));
		expect(document.querySelector('[data-glance-overall]')!.textContent).toContain('Not watched');
		const buttons = [...document.querySelectorAll('button')];
		expect(buttons.map((b) => b.textContent!.trim())).not.toContain('Sound now');
		buttons.find((b) => b.textContent!.trim() === 'Turn on Soundings')!.click();
		await vi.waitFor(() =>
			expect(posted()).toEqual([['/api/features', { feature: 'soundings', enabled: true }]])
		);
		openTab('Running now');
		expect(document.querySelector('[data-session]')).not.toBeNull();
		openTab('Findings');
		expect(document.getElementById('findings-title')).toBeNull();
		expect(heading('settings-title')).not.toBeNull();
	});

	it('flags long-running programs by the setting saved with the others', async () => {
		await show(view(), 'running');
		expect(document.querySelector('[data-monitor]')!.textContent).toContain('long-running');
		unmount(app!);
		document.body.innerHTML = '';
		await show(
			view({ settings: { ...DEFAULT_SOUNDINGS_SETTINGS, longRunningMinutes: 525_600 } }),
			'running'
		);
		expect(document.querySelector('[data-monitor]')!.textContent).not.toContain('long-running');
	});

	it('offers the threshold among the settings, at an hour by default', async () => {
		await show(view(), 'findings');
		const input = [...document.querySelectorAll<HTMLInputElement>('input[type="number"]')].find(
			(i) => i.closest('label')!.textContent!.includes('long-running over')
		)!;
		expect(input.value).toBe('60');
		expect(input.placeholder).toBe('60');
	});
});
