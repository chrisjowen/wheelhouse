import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstmateChat } from '$lib/client/chat.svelte';
import { calls } from '$lib/client/calls.svelte';
import { slideout } from '$lib/client/slideout.svelte';
import type { TaskSummary } from '$lib/types';
import { prGreen, taskSummary } from '../../../../tests/helpers/task-summary';

vi.mock('$app/state', () => ({ page: { data: {} } }));

const { default: Chat } = await import('./Chat.svelte');
const { page } = await import('$app/state');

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

const tasks: TaskSummary[] = [
	{ ...prGreen('chart'), shortTitle: 'Fleet chart' },
	taskSummary('build', 'working', { busy: true, shortTitle: 'Build the export' }),
	{
		...taskSummary('pdf', 'working', { shortTitle: 'North work' }),
		id: 'pdf@north-mate',
		secondMate: { id: 'north-mate', host: 'north-box', where: 'remote' }
	}
];

let app: ReturnType<typeof mount>;

beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('{}'))
	);
	Element.prototype.scrollIntoView = vi.fn();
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
		captain('u1', '10', 'How is everyone doing?'),
		firstmate('a1', '11', 'Here is the crew as it stands:\n\n```all-hands\n```'),
		record('d1', '11', { type: 'system', subtype: 'turn_duration', durationMs: 1000 })
	];
});

/** The chat, with All hands on (Settings → Experimental) or off. */
function mountChat(on: boolean) {
	(page.data as Record<string, unknown>).features = { allHands: on };
	document.body.innerHTML = '';
	app = mount(Chat, {
		target: document.body,
		props: {
			token: 't',
			railOpen: false,
			onToggleRail: () => {},
			health: { label: 'All quiet', tone: 'success' },
			now: Date.parse('2026-11-09T09:30:00Z'),
			tasks,
			projects: [{ id: 'lumen', name: 'lumen' }] as never
		}
	});
	flushSync();
}

afterEach(() => {
	delete (page.data as Record<string, unknown>).features;
	unmount(app);
	firstmateChat.records = [];
	firstmateChat.session = null;
	calls.muster = null;
	slideout.close();
	vi.unstubAllGlobals();
});

const card = () => document.querySelector<HTMLElement>('[data-all-hands]')!;

const bubble = () =>
	[...document.querySelectorAll('[data-bubble]')].find((b) =>
		b.getAttribute('data-bubble')?.startsWith('a1')
	)!;

describe('the All hands card', () => {
	beforeEach(() => mountChat(true));

	it('shows under Firstmate’s reply in place of its block', () => {
		expect(bubble().textContent).toContain('Here is the crew as it stands:');
		expect(bubble().textContent).not.toContain('all-hands');
		expect(document.querySelectorAll('[data-all-hands]')).toHaveLength(1);
		expect(card().querySelector('[data-all-hands-headline]')!.textContent).toContain(
			'1 thing needs you.'
		);
	});

	it('musters each crew behind its captain, whoever needs the captain first and jumping', () => {
		const crews = [...card().querySelectorAll<HTMLElement>('[data-muster]')];
		expect(crews.map((c) => c.dataset.muster)).toEqual([':firstmate', 'north-mate']);
		const own = [...crews[0].querySelectorAll<HTMLElement>('[data-all-hands-crew]')];
		expect(own.map((b) => b.dataset.allHandsCrew)).toEqual(['task:chart', 'task:build']);
		expect(own[0].querySelector('[data-crew-avatar]')!.getAttribute('data-crew-avatar')).toBe(
			'hail'
		);
		expect(own[0].querySelector('.crew-bang')).not.toBeNull();
		expect(own[1].querySelector('[data-crew-avatar]')!.getAttribute('data-crew-avatar')).toBe(
			'working'
		);
		expect(crews[0].textContent).toContain('1 needs you');
		expect(card().querySelector('[aria-label="Needs you"]')!.textContent).toContain('Fleet chart');
	});

	it('opens a crewmember’s task, and brings On deck forward for a crew or for everyone', () => {
		card().querySelector<HTMLButtonElement>('[data-all-hands-crew="task:build"]')!.click();
		flushSync();
		expect(slideout.taskId).toBe('build');
		card().querySelector<HTMLButtonElement>('[data-muster="north-mate"] button')!.click();
		expect(calls.muster).toBe('north-mate');
		[...card().querySelectorAll('button')].find((b) => b.textContent === 'Open On deck')!.click();
		expect(calls.muster).toBe('all');
	});
});

describe('the All hands block with All hands off (the default)', () => {
	beforeEach(() => mountChat(false));

	it('shows no card, and leaves the block out of the reply', () => {
		expect(document.querySelector('[data-all-hands]')).toBeNull();
		expect(bubble().textContent).toContain('Here is the crew as it stands:');
		expect(bubble().textContent).not.toContain('all-hands');
	});
});
