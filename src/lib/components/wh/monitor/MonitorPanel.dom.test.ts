import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonitorSnapshot } from '$lib/monitor';
import { fixtureSnapshot } from '$lib/server/monitor/testing';
import MonitorPanel from './MonitorPanel.svelte';

let app: ReturnType<typeof mount> | null = null;
let fetchMock: ReturnType<typeof vi.fn>;

const respond = (snapshot: MonitorSnapshot) =>
	vi.fn(async () => new Response(JSON.stringify(snapshot), { status: 200 }));

async function show(
	snapshot: MonitorSnapshot,
	props: {
		longRunningMinutes?: number;
		section?: 'running' | 'processes' | null;
		ports?: Record<number, number[]>;
		cpuPercent?: number;
	} = {}
) {
	fetchMock = respond(snapshot);
	vi.stubGlobal('fetch', fetchMock);
	app = mount(MonitorPanel, { target: document.body, props });
	await vi.waitFor(() =>
		expect(
			document.querySelector(props.section === 'processes' ? '[data-process]' : '[data-session]')
		).not.toBeNull()
	);
	flushSync();
}

beforeEach(() => {
	document.body.innerHTML = '';
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	vi.unstubAllGlobals();
});

const text = () => document.body.textContent!.replace(/\s+/g, ' ');
/** Every session's folded list of the programs it started. */
const programs = () => [...document.querySelectorAll<HTMLDetailsElement>('[data-programs]')];
const programsText = () =>
	programs()
		.map((d) => d.textContent)
		.join(' ');

const before = (a: Element, b: Element) =>
	Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('the Monitor panel', () => {
	it('asks the server for what is running and shows agents as cards and sessions as rows', async () => {
		await show(fixtureSnapshot());
		expect(fetchMock).toHaveBeenCalledWith('/api/soundings/monitor');
		expect(text()).toContain('5 sessions · 6 agents · 8 programs');
		// Counted from when this page got it: the fixtures are from years back by the server's clock.
		expect(text()).toContain('updated just now');
		expect(document.querySelectorAll('[data-session]')).toHaveLength(5);
		expect(document.querySelectorAll('[data-agent]')).toHaveLength(6);
		// The agent window's own Claude, and its worker badge.
		const row = document.querySelector('[data-session="602"]')!;
		expect(row.textContent).toContain('~/git/wheelhouse-monitor');
		expect(row.textContent).toContain('fm-wheelhouse-monitor-plugin');
		expect(row.textContent).toContain('tmux main:1');
		expect(document.querySelector('[data-session="1002"]')!.textContent).toContain('not in tmux');
	});

	it('says when an agent window and its session are a second mate, and keeps their Join', async () => {
		await show(fixtureSnapshot());
		const label = (el: Element) =>
			[...el.querySelectorAll('span')].filter((s) => s.textContent === 'Second mate');
		const session = document.querySelector('[data-session="602"]')!;
		const agent = document.querySelector('[data-agent="wheelhouse-monitor-plugin"]')!;
		// One chip on each row, beside the existing fm-<task> chip, with a title that says what it is.
		expect(label(session)).toHaveLength(1);
		expect(label(agent)).toHaveLength(1);
		expect(session.textContent).toContain('fm-wheelhouse-monitor-plugin');
		// The same chip shape as fm-<task>, in the brass second mates have elsewhere.
		for (const chip of [label(session)[0], label(agent)[0]])
			expect(chip.className).toMatch(/rounded-full border .*border-brass\/40 .*text-brass/);
		expect(label(agent)[0].title).toMatch(/second mate/);
		expect(
			[...session.querySelectorAll('span')].find(
				(s) => s.textContent === 'fm-wheelhouse-monitor-plugin'
			)!.title
		).toBe('Firstmate second mate');
		expect(session.querySelector('button')!.textContent).toContain('Join');
		expect(agent.querySelector('button')!.textContent).toContain('Join');
		// A worker's rows carry no such chip.
		for (const sel of ['[data-session="502"]', '[data-session="902"]', '[data-agent="idle-task"]'])
			expect(label(document.querySelector(sel)!)).toHaveLength(0);
		expect(document.querySelector('[data-session="902"]')!.textContent).toContain('fm-two-panes');
	});

	it('lists at most six agent cards and five session rows, with Show all for the rest', async () => {
		const snap = fixtureSnapshot();
		snap.agents.push(
			...[1, 2].map((i) => ({ ...snap.agents[0], taskId: `extra-${i}`, windowIndex: 90 + i }))
		);
		snap.sessions.push({ ...snap.sessions[0], pid: 7001 });
		await show(snap);
		const agents = document.querySelector('[data-agent]')!.closest('ul')!;
		expect(agents.querySelectorAll(':scope > li')).toHaveLength(6);
		expect(document.querySelectorAll('[data-session]')).toHaveLength(5);
		const more = (n: number) =>
			[...document.querySelectorAll('button')].find((b) =>
				b.textContent!.includes(`Show all ${n}`)
			)!;
		const agentsMore = more(8);
		agentsMore.click();
		flushSync();
		expect(agents.querySelectorAll(':scope > li')).toHaveLength(8);
		expect(agentsMore.textContent).toContain('Show fewer');
		// The sessions' own Show all sits right under their list (a session's programs have their own).
		const sessions = document.querySelector('[data-session]')!.closest('ul')!;
		(sessions.nextElementSibling as HTMLButtonElement).click();
		flushSync();
		expect(document.querySelectorAll('[data-session]')).toHaveLength(6);
	});

	it('keeps the programs folded, flags the long-running ones and caps each session', async () => {
		await show(fixtureSnapshot(), { longRunningMinutes: 60 });
		expect(programs().length).toBeGreaterThan(0);
		for (const d of programs()) expect(d.open).toBe(false);
		// 603 (one hour fifteen) and 606 (two days) are over an hour; 3 more elsewhere are not.
		expect(programsText().match(/long-running/g)!.length).toBeGreaterThanOrEqual(2);
		expect(text()).toMatch(/\d+ long-running/);
		// Masked command lines are all it ever shows.
		expect(programsText()).toContain('--token ***');
		expect(text()).not.toContain('abc123secret');
	});

	it('calls out what has run long above the agents, longest first, with where it came from', async () => {
		await show(fixtureSnapshot(), { longRunningMinutes: 60 });
		const callout = document.querySelector('[data-long]')!;
		expect(before(callout, document.querySelector('[data-agent]')!)).toBe(true);
		expect(callout.textContent).toMatch(/run longer than 1 hour/);
		const ages = [...callout.querySelectorAll('li')].map((li) => li.textContent!);
		expect(ages.length).toBeGreaterThanOrEqual(2);
		expect(ages[0]).toMatch(/\dd \d+h/);
		expect(ages[0]).toContain('from ');
	});

	it('moves the long-running line with the setting', async () => {
		await show(fixtureSnapshot(), { longRunningMinutes: 525_600 });
		expect(text()).not.toContain('long-running');
	});

	it('shows process text as text, never as HTML', async () => {
		await show(fixtureSnapshot());
		expect(document.querySelector('img')).toBeNull();
		expect(programsText()).toContain('<img src=x onerror=alert(1)>');
	});

	it('copies the join command and never runs anything', async () => {
		await show(fixtureSnapshot());
		const writeText = vi.fn(async () => {});
		vi.stubGlobal('navigator', { clipboard: { writeText } });
		const join = document.querySelector<HTMLButtonElement>('[data-session="602"] button')!;
		join.click();
		await tick();
		flushSync();
		expect(writeText).toHaveBeenCalledWith("tmux attach -t 'main:1'");
		expect(join.textContent).toContain('Copied');
		// A session outside tmux resumes from its folder.
		const resume = document.querySelector<HTMLButtonElement>('[data-session="1002"] button')!;
		resume.click();
		await tick();
		expect(writeText).toHaveBeenLastCalledWith(
			"cd '/Users/me/it'\\''s here' && claude --resume 55555555-5555-4555-8555-555555555555"
		);
		// No other request than the snapshot's.
		expect(fetchMock.mock.calls.every((c) => c[0] === '/api/soundings/monitor')).toBe(true);
	});

	it('shows the command to select when the clipboard is not available', async () => {
		await show(fixtureSnapshot());
		vi.stubGlobal('navigator', {});
		document.querySelector<HTMLButtonElement>('[data-session="602"] button')!.click();
		await tick();
		flushSync();
		expect(document.querySelector('[data-session="602"] code')!.textContent).toBe(
			"tmux attach -t 'main:1'"
		);
	});

	it('offers no Join for a window whose name a command cannot carry', async () => {
		await show(fixtureSnapshot());
		const unsafe = document.querySelector('[data-session="952"]')!;
		expect(unsafe.querySelector('button')).toBeNull();
		expect(unsafe.textContent).toContain('No join offered');
	});

	it('says what could not be read', async () => {
		const snap = fixtureSnapshot();
		snap.notes = [
			{ level: 'warn', text: 'tmux is not installed.' },
			{ level: 'info', text: 'tmux is not running.' }
		];
		await show(snap);
		expect(text()).toContain('tmux is not installed.');
		expect(text()).toContain('tmux is not running.');
	});

	it('keeps what it showed, and says so, when a refresh fails', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		try {
			await show(fixtureSnapshot());
			fetchMock.mockImplementation(async () => new Response('{}', { status: 503 }));
			vi.advanceTimersByTime(3100);
			await vi.waitFor(() => expect(text()).toContain('could not refresh'));
			expect(document.querySelectorAll('[data-session]')).toHaveLength(5);
		} finally {
			vi.useRealTimers();
		}
	});

	it('has nothing to say yet before the first answer', () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => new Promise(() => {}))
		);
		app = mount(MonitorPanel, { target: document.body, props: {} });
		flushSync();
		expect(text()).toContain('Reading what is running');
	});

	it('folds each session’s programs, and the agent’s under its card, with their ports', async () => {
		await show(fixtureSnapshot(), { ports: { 603: [8080] } });
		const list = document.querySelector<HTMLDetailsElement>('[data-programs="602"]')!;
		expect(list.open).toBe(false);
		expect(list.querySelector('summary')!.textContent).toMatch(/Programs\s*\d+\s*· 1 listening/);
		const row = list.querySelector('[data-program="603"]')!;
		expect(row.textContent).toContain(':8080');
		// The agent window running that session has the same list under its card.
		const card = document.querySelector('[data-agent="wheelhouse-monitor-plugin"]')!;
		expect(card.querySelector('[data-programs]')!.textContent).toContain(':8080');
	});

	it('lists the busiest processes by CPU or memory, the hogs and long-running ones flagged', async () => {
		await show(fixtureSnapshot(), { section: 'processes', cpuPercent: 80 });
		expect(document.querySelector('[data-monitor]')).toBeNull();
		const first = () => document.querySelector('[data-process]')!;
		expect(first().getAttribute('data-process')).toBe('605');
		expect(first().textContent).toContain('CPU hog');
		// 606 (sleep, two days) is a long-running program a session started.
		[...document.querySelectorAll('button')]
			.find((b) => b.textContent!.startsWith('Show all'))
			?.click();
		flushSync();
		expect(document.querySelector('[data-process="606"]')!.textContent).toContain('long-running');
		[...document.querySelectorAll('button')].find((b) => b.textContent === 'By memory')!.click();
		flushSync();
		expect(first().getAttribute('data-process')).toBe('502');
		expect(first().textContent).toContain('Claude session');
	});

	it('shows nothing, but keeps reading, with no section', async () => {
		fetchMock = respond(fixtureSnapshot());
		vi.stubGlobal('fetch', fetchMock);
		const heard: MonitorSnapshot[] = [];
		app = mount(MonitorPanel, {
			target: document.body,
			props: { section: null, onsnapshot: (s: MonitorSnapshot) => heard.push(s) }
		});
		await vi.waitFor(() => expect(heard.length).toBe(1));
		expect(document.body.textContent!.trim()).toBe('');
	});
});
