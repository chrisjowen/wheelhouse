import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseNotification, type FleetNotification } from '$lib/notifications';

vi.mock('$app/state', () => ({ page: { data: { sessionToken: 'tok' } } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));

const { undo, fleetReplies, FLEET_REPLIES_KEY } = await import('$lib/client/dismiss.svelte');
const { default: FleetCard } = await import('./FleetCard.svelte');

const NOW = 1_797_000_000_000;
const note = (over: Record<string, unknown> = {}): FleetNotification =>
	parseNotification(
		{
			id: 'ntf_3x8k2m9q4w7e',
			seq: 1,
			kind: 'question',
			title: 'Which bucket for the exports?',
			body: '',
			source: {
				type: 'ship',
				member: { id: 'u1', name: 'Tom Reyes', login: 'tom' },
				ship: { id: 'm1', name: 'tom-mbp' },
				via: 'manual'
			},
			about: {},
			to: { fleet: true },
			// No Reply action from Fleetyard: the card offers one anyway, since a person sent it.
			actions: [{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' }],
			at: NOW - 60_000,
			expiresAt: null,
			state: 'open',
			stateAt: NOW - 60_000,
			task: null,
			...over
		},
		'acme'
	)!;

let app: ReturnType<typeof mount> | null = null;
let fetchMock: ReturnType<typeof vi.fn>;
const draw = (n: FleetNotification) => {
	app = mount(FleetCard, { target: document.body, props: { n, now: NOW, token: 'tok' } });
	flushSync();
};

beforeEach(() => {
	localStorage.clear();
	fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
	vi.stubGlobal('fetch', fetchMock);
	document.body.innerHTML = '';
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	undo.close();
	vi.unstubAllGlobals();
});

describe('FleetCard', () => {
	it('replies to the person who sent it, and keeps the reply on the card', async () => {
		draw(note());
		document.querySelector<HTMLElement>('[data-fleet-reply]')!.click();
		await tick();
		const box = document.querySelector<HTMLTextAreaElement>('textarea')!;
		box.value = 'The cold one, please';
		box.dispatchEvent(new Event('input'));
		document.querySelector<HTMLFormElement>('form')!.requestSubmit();
		await vi.waitFor(() => expect(document.querySelector('[data-fleet-replied]')).not.toBeNull());
		const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
		expect(body).toMatchObject({ to: { people: ['tom'] }, re: 'ntf_3x8k2m9q4w7e', kind: 'note' });
		expect(fleetReplies.of('ntf_3x8k2m9q4w7e').map((r) => r.text)).toEqual([
			'The cold one, please'
		]);
		expect(localStorage.getItem(FLEET_REPLIES_KEY)).toContain('The cold one, please');
	});

	it('says there is no one to reply to on a card an event source sent', () => {
		draw(
			note({
				id: 'ntf_source00001',
				source: { type: 'source', source: { id: 's1', name: 'CI', preset: 'github' }, via: 'rule' }
			})
		);
		expect(document.querySelector('[data-fleet-reply]')).toBeNull();
		expect(document.querySelector('[data-fleet-no-reply]')?.textContent).toContain(
			'not a person: no one to reply to'
		);
	});

	it('dismisses with the ×, and Undo brings it back', async () => {
		draw(note({ id: 'ntf_dismiss0001' }));
		document.querySelector<HTMLElement>('[data-fleet-dismiss]')!.click();
		await vi.waitFor(() => expect(undo.current?.text).toContain('Which bucket'));
		expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toMatchObject({
			state: 'dismissed'
		});
		undo.take();
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toMatchObject({ state: 'open' });
	});
});
