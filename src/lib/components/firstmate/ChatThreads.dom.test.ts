import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aliases } from '$lib/client/aliases.svelte';
import { firstmateChat, READ_BACK_RECORDS } from '$lib/client/chat.svelte';
import { READ_BACK_PAGES, WINDOW_ITEMS } from '$lib/chat/window';
import { live } from '$lib/client/live.svelte';
import type { Project, TaskSummary } from '$lib/types';
import { taskSummary } from '../../../../tests/helpers/task-summary';

// The page's data, as each test sets it.
const state = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown> } }));
vi.mock('$app/state', () => state);

const { default: Chat } = await import('./Chat.svelte');

const record = (uuid: string, at: string, rest: Record<string, unknown>) => ({
	uuid,
	timestamp: `2026-11-09T09:${at}:00.000Z`,
	sessionId: 's',
	...rest
});
const captain = (uuid: string, at: string, content: string) =>
	record(uuid, at, { type: 'user', message: { role: 'user', content } });
const firstmate = (uuid: string, at: string, text: string) =>
	record(uuid, at, {
		type: 'assistant',
		message: { id: uuid, role: 'assistant', content: [{ type: 'text', text }] }
	});
const done = (uuid: string, at: string) =>
	record(uuid, at, { type: 'system', subtype: 'turn_duration', durationMs: 1000 });

const project = (id: string): Project => ({
	id,
	name: id,
	description: null,
	posture: null,
	registered: true,
	path: null,
	passage: null
});

let app: ReturnType<typeof mount>;
let fetchMock: ReturnType<typeof vi.fn>;
const pick = vi.fn();
const focusOn = vi.fn();
const toggleRail = vi.fn();

const open = (
	thread: string | null,
	{
		now = '09:30',
		tasks = [],
		focusTask = null
	}: { now?: string; tasks?: TaskSummary[]; focusTask?: string | null } = {}
) => {
	document.body.innerHTML = '';
	app = mount(Chat, {
		target: document.body,
		props: {
			token: 't',
			railOpen: false,
			onToggleRail: toggleRail,
			health: { label: 'All quiet', tone: 'success' },
			now: Date.parse(`2026-11-09T${now}:00Z`),
			projects: [project('tidepool'), project('lumen')],
			tasks,
			thread,
			onPickThread: pick,
			focusTask,
			onFocusTask: focusOn
		}
	});
	flushSync();
};

/** Types a message into the box and sends it; resolves with the text Firstmate receives. */
async function send(words: string): Promise<string> {
	const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
	editor.textContent = words;
	editor.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	editor.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
	);
	await vi.waitFor(() =>
		expect(fetchMock.mock.calls.some(([url]) => url === '/api/firstmate/input')).toBe(true)
	);
	const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/firstmate/input')!;
	return JSON.parse((init as RequestInit).body as string).text as string;
}

beforeEach(() => {
	state.page.data = {};
	pick.mockClear();
	focusOn.mockClear();
	toggleRail.mockClear();
	fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
	vi.stubGlobal('fetch', fetchMock);
	Element.prototype.scrollIntoView = vi.fn();
	localStorage.clear();
	firstmateChat.session = {
		schema: 'wheelhouse-firstmate-session.v1',
		state: 'ours',
		reason: null,
		canSend: true,
		attach: null,
		skipPermissions: false,
		picker: null,
		menu: null,
		busy: false
	};
	firstmateChat.records = [
		captain('u1', '01', '[project tidepool] Never retry a POST.'),
		firstmate('a1', '02', '<!-- project: tidepool -->\nDone, it is a hard requirement now.'),
		done('d1', '02'),
		captain('u2', '05', 'morning'),
		firstmate(
			'a2',
			'06',
			'Round-up:\n\n<!-- project: lumen -->\nShare links are green.\n\n<!-- project: tidepool -->\nThe scout is back.'
		),
		done('d2', '06')
	];
});

afterEach(() => {
	unmount(app);
	aliases.names = {};
	for (const p of firstmateChat.pending) firstmateChat.dismiss(p.id);
	firstmateChat.records = [];
	firstmateChat.session = null;
	vi.unstubAllGlobals();
});

const bubble = (id: string) => document.querySelector<HTMLElement>(`[data-bubble="${id}"]`);
const bubbles = () => [...document.querySelectorAll<HTMLElement>('[data-bubble]')];
const tags = () => [...document.querySelectorAll('.thread-tag')].map((t) => t.textContent?.trim());

describe('threads in the chat', () => {
	it('tags every message, and shows a message without the thread it was sent in', () => {
		open(null);
		expect(bubble('u1')!.textContent).toBe('Never retry a POST.');
		expect(bubble('a1-t')!.textContent).not.toContain('project:');
		expect(tags()).toEqual(['tidepool', 'tidepool', 'Unsorted', 'lumen', 'tidepool']);
	});

	it('shows only the thread being read, a round-up only its part about it', () => {
		open('tidepool');
		expect(bubble('u2')).toBeNull();
		const roundup = bubble('a2-t')!;
		expect(roundup.textContent).toContain('Round-up:');
		expect(roundup.textContent).toContain('The scout is back.');
		expect(roundup.textContent).not.toContain('Share links');
		expect(
			document.querySelector('[data-other-threads]')!.textContent!.replace(/\s+/g, ' ')
		).toMatch(/1 part about other threads/);
	});

	it('sends a message in the thread being read', async () => {
		open('lumen');
		expect(document.querySelector('[data-send-in]')!.textContent).toMatch(/Sent in\s*lumen/);
		const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
		editor.textContent = 'ship it';
		editor.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		editor.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
		);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/firstmate/input')!;
		expect(JSON.parse((init as RequestInit).body as string).text).toBe('[project lumen] ship it');
	});

	it('sends a message starting with #<thread> there instead', async () => {
		open('lumen');
		const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
		editor.textContent = '#tidepool and the scout?';
		editor.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		editor.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
		);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/firstmate/input')!;
		expect(JSON.parse((init as RequestInit).body as string).text).toBe(
			'[project tidepool] and the scout?'
		);
	});
	it('keeps a message out of the thread when the thread list changes', async () => {
		open('lumen');
		document
			.querySelector<HTMLButtonElement>('[aria-label="Send this message in no thread"]')!
			.click();
		flushSync();
		aliases.set('lumen', 'Lumen app');
		flushSync();
		expect(document.querySelector('[data-send-in]')!.textContent).toMatch(/Sent in no thread/);
		const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
		editor.textContent = 'just thinking';
		editor.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		editor.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
		);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/firstmate/input')!;
		expect(JSON.parse((init as RequestInit).body as string).text).toBe('just thinking');
	});

	it('shows a round-up that ends in a form whole, with its form, in each of its threads', () => {
		firstmateChat.records = [
			firstmate(
				'a3',
				'07',
				'Two calls:\n\n<!-- project: lumen -->\nShip the share links?\n\n<!-- project: tidepool -->\nKeep the retries?\n\n```decision-form\nWhich first?\n- Lumen\n- Tidepool\n```'
			),
			done('d3', '07')
		];
		for (const [i, t] of ['lumen', 'tidepool'].entries()) {
			if (i) unmount(app);
			open(t);
			const reply = bubble('a3-t')!;
			expect(reply.textContent).toContain('Ship the share links?');
			expect(reply.textContent).toContain('Keep the retries?');
			expect(document.querySelector('[data-chat-form]')!.textContent).toContain('Which first?');
		}
	});

	it('tags a round-up that ends in a form with each of its threads in the All view', () => {
		firstmateChat.records = [
			firstmate(
				'a3',
				'07',
				'Two calls:\n\n<!-- project: lumen -->\nShip the share links?\n\n<!-- project: tidepool -->\nKeep the retries?\n\n```decision-form\nWhich first?\n- Lumen\n- Tidepool\n```'
			),
			done('d3', '07')
		];
		open(null);
		expect(tags()).toEqual(['lumen', 'tidepool']);
		const reply = bubble('a3-t')!;
		expect(reply.textContent).toContain('Two calls:');
		expect(reply.textContent).toContain('Ship the share links?');
		expect(reply.textContent).toContain('Keep the retries?');
		expect(reply.textContent).not.toContain('decision-form');
		expect(document.querySelector('[data-chat-form]')!.textContent).toContain('Which first?');
	});

	it('shows a tag’s thread from its name, and keeps moving the message to its caret', () => {
		open(null);
		const lumen = [...document.querySelectorAll<HTMLButtonElement>('.thread-tag-show')].find(
			(b) => b.textContent?.trim() === 'lumen'
		)!;
		lumen.click();
		expect(pick).toHaveBeenCalledWith('lumen');
		expect(document.querySelectorAll('.thread-tag-move').length).toBe(5);
	});

	it('sends a reply in the thread of the message it answers', async () => {
		open(null);
		bubble('a1-t')!.closest('.bubble-row')!.querySelector<HTMLButtonElement>('.reply-btn')!.click();
		flushSync();
		expect(document.querySelector('[data-send-in]')!.textContent!.replace(/\s+/g, ' ')).toMatch(
			/Sent in tidepool.*from the message you’re replying to/
		);
		expect(await send('make it a lint rule')).toBe(
			'> Replying to Firstmate: “Done, it is a hard requirement now.”\n\n[project tidepool] make it a lint rule'
		);
	});

	describe('reading one thread or task', () => {
		// A tidepool task, with Firstmate's words about it and about tidepool in general.
		const retries = taskSummary('tp-retries', 'with-firstmate', {
			projectId: 'tidepool',
			shortTitle: 'No POST retries'
		});
		const aboutRetries = () => {
			firstmateChat.records = [
				firstmate('a1', '01', '<!-- project: tidepool/tp-retries -->\nRetries are off for POSTs.'),
				done('d1', '01'),
				firstmate('a2', '02', '<!-- project: tidepool -->\nThe scout is back.'),
				done('d2', '02')
			];
		};

		it('has no lane tags over the chat: the task rail beside it is the filter', () => {
			open(null);
			expect(document.querySelector('[data-lanes]')).toBeNull();
			// A phone's bar names what is read, and opens the tasks.
			const bar = document.querySelector<HTMLButtonElement>('[data-phone-tasks]')!;
			expect(bar.textContent).toContain('All conversation');
			bar.click();
			expect(toggleRail).toHaveBeenCalled();
		});

		it('focused on a task, shows only what is about it, and sends in that task', async () => {
			aboutRetries();
			open(null, { tasks: [retries], focusTask: 'tp-retries' });
			expect(bubble('a1-t')).not.toBeNull();
			expect(bubble('a2-t')).toBeNull();
			expect(document.querySelector('[data-send-in]')!.textContent!.replace(/\s+/g, ' ')).toMatch(
				/Sent in tidepool.*No POST retries.*the task you’re focused on/
			);
			expect(await send('ship it')).toBe('[project tidepool/tp-retries] ship it');
		});

		it('with pieces of work on, focused on any part, reads every part’s messages', () => {
			// The task's follow-up, and the decision about the follow-up: linked by origin.
			const rework = taskSummary('tp-retries-b', 'working', {
				projectId: 'tidepool',
				origin: 'tp-retries',
				shortTitle: 'Retry GETs only'
			});
			const go = taskSummary('tp-retries-go', 'needs-decision', {
				kind: 'captain',
				projectId: 'tidepool',
				origin: 'tp-retries-b',
				shortTitle: 'Ship GET retries?'
			});
			const alone = taskSummary('tp-other', 'working', {
				projectId: 'tidepool',
				shortTitle: 'Something else'
			});
			firstmateChat.records = [
				firstmate('a1', '01', '<!-- project: tidepool/tp-retries -->\nRetries are off for POSTs.'),
				done('d1', '01'),
				firstmate('a2', '02', '<!-- project: tidepool/tp-retries-b -->\nGETs retry now.'),
				done('d2', '02'),
				firstmate('a3', '03', '<!-- project: tidepool/tp-retries-go -->\nNoted, shipping it.'),
				done('d3', '03'),
				firstmate('a4', '04', '<!-- project: tidepool/tp-other -->\nUnrelated.'),
				done('d4', '04')
			];
			const tasks = [retries, rework, go, alone];
			// Off (the default), a task reads only its own.
			open(null, { tasks, focusTask: 'tp-retries' });
			expect(['a1-t', 'a2-t', 'a3-t'].map((id) => !!bubble(id))).toEqual([true, false, false]);
			unmount(app);
			state.page.data = { features: { taskGrouping: true } };
			for (const focusTask of ['tp-retries', 'tp-retries-b', 'tp-retries-go']) {
				open(null, { tasks, focusTask });
				expect(['a1-t', 'a2-t', 'a3-t'].map((id) => !!bubble(id))).toEqual([true, true, true]);
				expect(bubble('a4-t')).toBeNull();
				unmount(app);
			}
			// A task with no origin reads only its own.
			open(null, { tasks, focusTask: 'tp-other' });
			expect(['a1-t', 'a2-t', 'a3-t', 'a4-t'].map((id) => !!bubble(id))).toEqual([
				false,
				false,
				false,
				true
			]);
		});

		it('focuses on a tag’s task when the fleet has it', () => {
			aboutRetries();
			open(null, { tasks: [retries] });
			const tag = [...document.querySelectorAll<HTMLButtonElement>('.thread-tag-show')].find((b) =>
				b.textContent?.includes('No POST retries')
			)!;
			tag.click();
			expect(focusOn).toHaveBeenCalledWith('tp-retries');
			expect(pick).not.toHaveBeenCalled();
		});

		it('says where a message goes inside the box too, for a phone', () => {
			open('lumen');
			expect(document.querySelector('[data-send-in-inline]')!.textContent).toContain('lumen');
		});

		it('sends a message in the thread of the last one while it is fresh, and says so', async () => {
			open(null, { now: '09:10' });
			expect(document.querySelector('[data-send-in]')!.textContent!.replace(/\s+/g, ' ')).toMatch(
				/Sent in tidepool.*carries on from the/
			);
			expect(await send('and the lumen links?')).toBe('[project tidepool] and the lumen links?');
		});

		it('carries no thread on once the last message is older than a quarter of an hour', () => {
			open(null, { now: '09:30' });
			expect(document.querySelector('[data-send-in]')).toBeNull();
		});
	});
});

describe('a task that runs thinly through a long chat', () => {
	// Every tenth exchange is about tp-retries; the rest about another tidepool task.
	const retries = taskSummary('tp-retries', 'working', {
		projectId: 'tidepool',
		shortTitle: 'No POST retries'
	});
	const queued = taskSummary('tp-new', 'queued', { projectId: 'tidepool', shortTitle: 'New' });
	const exchange = (p: string, i: number) => {
		const m = String(i % 60).padStart(2, '0');
		const task = i % 10 === 0 ? 'tp-retries' : 'tp-other';
		return [
			captain(`${p}q${i}`, m, `[project tidepool/${task}] Question ${i}`),
			firstmate(`${p}r${i}`, m, `<!-- project: tidepool/${task} -->\nAnswer ${i}`),
			done(`${p}d${i}`, m)
		];
	};
	const chat = (p: string, from: number, to: number) =>
		Array.from({ length: to - from }, (_, k) => exchange(p, from + k)).flat();
	const history = () =>
		fetchMock.mock.calls.filter(([url]) => String(url).includes('/chat/history'));
	/** The top of the chat in view, as when a focused task's few messages do not fill it. */
	const topInView = () =>
		vi.stubGlobal(
			'IntersectionObserver',
			class {
				constructor(private cb: IntersectionObserverCallback) {}
				observe() {
					this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
				}
				disconnect() {}
			}
		);

	beforeEach(() => {
		firstmateChat.synced = true;
		firstmateChat.history = [];
		firstmateChat.older = 'unknown';
	});
	afterEach(() => {
		firstmateChat.synced = false;
		firstmateChat.history = [];
		firstmateChat.older = 'unknown';
	});

	it('opens at its own latest messages, however far apart they are', () => {
		// 80 of its messages among 800: the window holds the latest WINDOW_ITEMS of them.
		firstmateChat.records = chat('', 0, 400);
		open(null, { tasks: [retries], focusTask: 'tp-retries' });
		const drawn = bubbles().map((b) => b.dataset.bubble);
		expect(drawn).toHaveLength(WINDOW_ITEMS);
		expect(drawn.at(-1)).toBe('r390-t');
		expect(drawn[0]).toBe(`q${400 - (WINDOW_ITEMS / 2) * 10}`);
	});

	it('reads the archive only when the captain scrolls up, a few pages at a time', async () => {
		topInView();
		firstmateChat.records = chat('', 0, 30);
		let page = 0;
		fetchMock.mockImplementation(async (url: string) => {
			if (!String(url).includes('/chat/history')) return new Response('{}', { status: 200 });
			// Earlier pages hold nothing about the queued task.
			page++;
			return Response.json({ available: true, records: chat(`p${page}-`, 0, 9), more: true });
		});
		open(null, { tasks: [retries, queued], focusTask: 'tp-new' });
		await new Promise((r) => setTimeout(r, 50));
		// Opening it reads nothing more, though the top of the chat is in view.
		expect(history()).toHaveLength(0);
		// It says how far back the chat has been read, and offers to read further.
		const earlier = document.querySelector<HTMLElement>('[data-read-back-to]')!;
		expect(earlier.textContent).toMatch(/^Nothing here since .+ · Show earlier messages$/);
		// The captain scrolls up: one ask reads a few small pages, not the whole archive.
		const scroller = document.querySelector<HTMLElement>('.overflow-y-auto')!;
		scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -60 }));
		await vi.waitFor(() => expect(history()).toHaveLength(READ_BACK_PAGES));
		await new Promise((r) => setTimeout(r, 50));
		expect(history()).toHaveLength(READ_BACK_PAGES);
		expect(String(history()[0][0])).toContain(`limit=${READ_BACK_RECORDS}`);
	});

	it('stops reading once a page holds something of the task', async () => {
		topInView();
		firstmateChat.records = chat('', 1, 9);
		fetchMock.mockImplementation(async (url: string) =>
			String(url).includes('/chat/history')
				? Response.json({ available: true, records: chat('old-', 0, 1), more: true })
				: new Response('{}', { status: 200 })
		);
		open(null, { tasks: [retries], focusTask: 'tp-retries' });
		await new Promise((r) => setTimeout(r, 50));
		expect(bubbles()).toHaveLength(0);
		document
			.querySelector<HTMLElement>('.overflow-y-auto')!
			.dispatchEvent(new WheelEvent('wheel', { deltaY: -60 }));
		await vi.waitFor(() => expect(bubble('old-r0-t')).not.toBeNull());
		await new Promise((r) => setTimeout(r, 50));
		expect(history()).toHaveLength(1);
	});
});

describe('the Health thread', () => {
	const healthChat = (clearedAt: string | null = null, dismissed: string[] = []) => {
		live.soundings = {
			on: true,
			cards: [
				{
					id: 'r1',
					at: '2026-11-09T09:03:00.000Z',
					headline: 'A background service is crash-looping.',
					title: 'Crash loop',
					cause: null,
					fix: null,
					more: 0
				}
			],
			clearedAt,
			dismissed
		};
		firstmateChat.records = [
			...firstmateChat.records,
			firstmate('h1', '04', '<!-- project: health -->\nThe claw agent has a bad config key.'),
			done('dh', '04')
		];
	};
	afterEach(() => {
		live.soundings = { on: false, cards: [], clearedAt: null, dismissed: [] };
	});

	it('keeps Soundings and Firstmate’s replies to it out of All conversation', () => {
		healthChat();
		open(null);
		expect(document.querySelector('[data-soundings-card]')).toBeNull();
		expect(bubble('h1-t')).toBeNull();
		expect(bubble('u1')).not.toBeNull();
	});

	it('reads them together in their own thread, with a Clear', () => {
		healthChat();
		open('health');
		expect(document.querySelector('[data-soundings-card]')).not.toBeNull();
		expect(bubble('h1-t')!.textContent).toContain('bad config key');
		expect(bubble('u1')).toBeNull();
		expect(document.querySelector('[data-health-clear]')).not.toBeNull();
	});

	it('hides what was cleared or dismissed until Show earlier messages', () => {
		healthChat('2026-11-09T09:03:30.000Z');
		open('health');
		expect(document.querySelector('[data-soundings-card]')).toBeNull();
		expect(bubble('h1-t')).not.toBeNull();
		const bar = document.querySelector('[data-health-bar]')!;
		expect(bar.textContent!.replace(/\s+/g, ' ')).toMatch(/1 handled item hidden/);
		document.querySelector<HTMLButtonElement>('[data-health-earlier]')!.click();
		flushSync();
		expect(document.querySelector('[data-soundings-card]')).not.toBeNull();
	});

	it('dismisses one finding, kept by Soundings', async () => {
		healthChat();
		open('health');
		document.querySelector<HTMLButtonElement>('[data-health-dismiss="r1"]')!.click();
		flushSync();
		expect(document.querySelector('[data-soundings-card]')).toBeNull();
		await vi.waitFor(() =>
			expect(fetchMock.mock.calls.some(([url]) => url === '/api/soundings')).toBe(true)
		);
		const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/soundings')!;
		expect(JSON.parse((init as RequestInit).body as string)).toEqual({
			action: 'dismiss',
			id: 'r1'
		});
	});
});

describe('a New task conversation', () => {
	beforeEach(() => {
		firstmateChat.records = [
			...firstmateChat.records,
			firstmate('s1', '05', '<!-- project: spec-abc123 -->\nWhat should the export cover?'),
			done('ds', '05')
		];
	});

	it('reads in All conversation as any other thread while New task is off', () => {
		open(null);
		expect(bubble('s1-t')).not.toBeNull();
	});

	it('is kept apart from All conversation while New task is on', () => {
		state.page.data = { features: { newTask: true } };
		open(null);
		expect(bubble('s1-t')).toBeNull();
		expect(bubble('u1')).not.toBeNull();
	});
});
