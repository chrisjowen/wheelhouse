import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstmateChat } from '$lib/client/chat.svelte';
import type { Project } from '$lib/types';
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

const tasks = [
	taskSummary('retry', 'working', { projectId: 'tidepool', shortTitle: 'Retry with backoff' }),
	taskSummary('share', 'working', { projectId: 'lumen', shortTitle: 'Share links' })
];

let app: ReturnType<typeof mount>;
let fetchMock: ReturnType<typeof vi.fn>;

/** The chat as At sea shows it: one task's stream, its latest few, a heading of its own. */
const open = (task: string, topic = 'tidepool', latest = 3) => {
	document.body.innerHTML = '';
	app = mount(Chat, {
		target: document.body,
		props: {
			token: 't',
			now: Date.parse('2026-11-09T09:30:00Z'),
			projects: [project('tidepool'), project('lumen')],
			tasks,
			stream: { topic, task },
			latest,
			head: createRawSnippet(() => ({ render: () => '<div data-test-head>The stream</div>' }))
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
	// Four exchanges about the retry task, one about share links between them, one about nothing.
	firstmateChat.records = [
		captain('r1', '01', '[project tidepool/retry] Never retry a POST.'),
		firstmate('f1', '02', '<!-- project: tidepool/retry -->\nA hard requirement now.'),
		done('d1', '02'),
		captain('s1', '03', '[project lumen/share] How long are the tokens?'),
		firstmate('f2', '04', '<!-- project: lumen/share -->\nSixteen characters.'),
		done('d2', '04'),
		captain('r2', '05', '[project tidepool/retry] How many attempts?'),
		firstmate('f3', '06', '<!-- project: tidepool/retry -->\nThree, with jitter.'),
		done('d3', '06'),
		captain('u1', '07', 'morning'),
		firstmate('f4', '08', 'Morning, captain.'),
		done('d4', '08')
	];
});

afterEach(() => {
	unmount(app);
	for (const p of firstmateChat.pending) firstmateChat.dismiss(p.id);
	firstmateChat.records = [];
	firstmateChat.session = null;
	vi.unstubAllGlobals();
});

const bubble = (id: string) => document.querySelector<HTMLElement>(`[data-bubble="${id}"]`);
const earlier = () => document.querySelector<HTMLButtonElement>('[data-stream-earlier]');

describe('a task’s stream (At sea)', () => {
	it('shows only that task’s messages, under its own heading in place of the lanes', () => {
		open('retry', 'tidepool', 10);
		expect(document.querySelector('[data-test-head]')?.textContent).toBe('The stream');
		expect(document.querySelector('[data-lanes]')).toBeNull();
		for (const id of ['r1', 'f1-t', 'r2', 'f3-t']) expect(bubble(id)).not.toBeNull();
		for (const id of ['s1', 'f2-t', 'u1', 'f4-t']) expect(bubble(id)).toBeNull();
		expect(earlier()).toBeNull();
	});

	it('shows its latest few, and the rest a "Show earlier" at a time', () => {
		open('retry', 'tidepool', 3);
		expect(bubble('r1')).toBeNull();
		for (const id of ['f1-t', 'r2', 'f3-t']) expect(bubble(id)).not.toBeNull();
		expect(earlier()?.textContent?.trim()).toBe('Show 1 earlier in this stream');

		earlier()!.click();
		flushSync();
		expect(bubble('r1')).not.toBeNull();
		expect(earlier()).toBeNull();
	});

	it('sends what the captain writes there in the task’s thread', async () => {
		open('retry');
		expect(await send('Make it four.')).toBe('[project tidepool/retry] Make it four.');
	});

	it('says so when the chat has nothing about the task yet', () => {
		open('quiet', 'tidepool');
		expect(document.querySelector('[data-stream-empty]')).not.toBeNull();
		expect(bubble('r1')).toBeNull();
	});

	it('leaves the On deck button out without a rail to show', () => {
		open('retry');
		expect(document.querySelector('[aria-label="Show tasks and decisions"]')).toBeNull();
	});
});
