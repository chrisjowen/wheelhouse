import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	page: { data: { sessionToken: 't' } as Record<string, unknown> }
}));
vi.mock('$app/state', () => state);

const { default: FleetFeedbackSheet } = await import('./FleetFeedbackSheet.svelte');
const { fleetFeedback } = await import('$lib/client/fleetfeedback.svelte');

const task = { id: 'fm-a', title: 'A task', url: 'http://127.0.0.1:5173/' };
const limits = { maxMinutes: 24 * 60, interact: true, scribe: true };
const fleet = (people: { id: string; name: string; login: string | null }[]) => ({
	fleets: [{ slug: 'larkspur', name: 'Larkspur Market', people, limits, mayAsk: true, why: null }],
	message: null
});

let app: ReturnType<typeof mount> | null = null;
let asked: Record<string, unknown> | null;

function serve(who: ReturnType<typeof fleet>) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url.endsWith('/who')) return new Response(JSON.stringify(who), { status: 200 });
			asked = JSON.parse(String(init?.body));
			return new Response(JSON.stringify({ message: 'stop here' }), { status: 400 });
		})
	);
}

async function open() {
	fleetFeedback.sheet = { kind: 'request', task };
	app = mount(FleetFeedbackSheet, { target: document.body });
	flushSync();
	await vi.waitFor(() =>
		expect($('[data-fleet-feedback-request], [data-fleet-feedback-invite]')).not.toBeNull()
	);
}

const $ = (s: string) => document.querySelector<HTMLElement>(s);

beforeEach(() => {
	asked = null;
	// The fleet selected in the header's switcher: the one the sheet asks.
	state.page.data.fleetChip = { current: { slug: 'larkspur', name: 'Larkspur Market' } };
	document.body.innerHTML = '';
	vi.stubGlobal('open', () => null);
});

afterEach(() => {
	fleetFeedback.sheet = null;
	if (app) unmount(app);
	app = null;
	vi.unstubAllGlobals();
});

describe('Ask the fleet to review, on a live preview', () => {
	it('asks the fleet selected in the header, never which: with none selected, it says so', async () => {
		state.page.data.fleetChip = { current: null };
		serve(fleet([{ id: 'u-priya', name: 'Priya Nair', login: 'priya-nair' }]));
		fleetFeedback.sheet = { kind: 'request', task };
		app = mount(FleetFeedbackSheet, { target: document.body });
		flushSync();
		await vi.waitFor(() => expect($('[data-fleet-feedback-unselected]')).not.toBeNull());
		expect($('[data-fleet-feedback-unselected]')!.textContent).toContain('Larkspur Market');
		expect($('[data-fleet-feedback-request]')).toBeNull();
	});

	it('asks only who and a note, with the rest behind More, and sends the defaults to anyone', async () => {
		serve(fleet([{ id: 'u-priya', name: 'Priya Nair', login: 'priya-nair' }]));
		await open();
		expect(document.body.textContent).toContain('Ask the fleet to review');
		expect($('[data-fleet-feedback-settings]')).toBeNull();
		expect($('[data-fleet-feedback-more]')!.textContent).toContain('click and type · scribe on');

		const to = $('[data-fleet-feedback-to]') as HTMLSelectElement;
		expect([...to.options].map((o) => o.textContent)).toEqual([
			'Anyone in Larkspur Market',
			'Priya Nair'
		]);
		$('[data-fleet-feedback-send]')!.click();
		await vi.waitFor(() => expect(asked).not.toBeNull());
		expect(asked).toMatchObject({
			reviewers: 'everyone',
			minutes: 24 * 60,
			lookOnly: false,
			scribe: true
		});
	});

	it('shows the settings under More', async () => {
		serve(fleet([{ id: 'u-priya', name: 'Priya Nair', login: 'priya-nair' }]));
		await open();
		$('[data-fleet-feedback-more]')!.click();
		flushSync();
		expect($('[data-fleet-feedback-settings]')).not.toBeNull();
	});

	it('offers Invite a teammate when nobody else is in the fleet', async () => {
		serve(fleet([]));
		await open();
		expect($('[data-fleet-feedback-request]')).toBeNull();
		const invite = $('[data-fleet-feedback-invite] a') as HTMLAnchorElement;
		expect(invite.textContent).toContain('Invite a teammate');
		expect(invite.getAttribute('href')).toBe('/fleet/people');
	});
});
