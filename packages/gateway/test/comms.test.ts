// Fleet comms (docs/design.md, "Fleet comms"), end to end through the gateway: only a fleet's members,
// on a plan with fleet chat, read it; a message lands once per client id; a reader catches up from its
// cursor or is told to start again from a snapshot; reads follow a person; a cloud machine reads but never
// posts; the retention sweep drops old crew-room talk and done-with topics and keeps open ones; and
// Fleetyard's page is the fleet's comms, with getting started a page of its own. Live on Fleetyard: a
// browser's socket answers only its own origin, signed in, in the fleet; it catches up from a cursor (or
// sends a snapshot), then sends each event once as it lands; presence is around, heads down or away and
// nothing more; and a person's reads reach their other windows. A member asks the fleet to review their
// PR: one review topic, backed by a review request in the fleet's home team, which follows the PR as it
// is merged or closed, said only by whoever asked. Any member sends their own first mate to it; its verdict
// lands once per open ask, only from the asking member's own computer, and moves their reviewer state.
// A member asks the fleet a question; whoever asked, whoever answered, or an owner or admin saves a reply
// to the home team's Docket as a `faq`, through the facts path, once: then the question is answered.
import type WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { KNOWLEDGE_WRITER, REVIEW_WRITER, slugOf } from '../src/comms/comms.js';
import { RETENTION_DAYS } from '../src/comms/store.js';
import {
	fleetComms,
	fleetCommsAsk,
	fleetCommsKnowledge,
	fleetCommsPost,
	fleetCommsQuestion,
	fleetCommsRead,
	fleetCommsReview,
	fleetCommsReviewState,
	fleetCommsSnapshot,
	fleetCommsVerdict,
	fleetsCreate,
	fleetsJoin
} from '../src/connector/fleets.js';
import type { PortalError } from '../src/connector/portal.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
/** Ann makes Harbor & Vale; Bea joins it; Cal is in no fleet of theirs. */
let ann: Flow, bea: Flow, cal: Flow;
type Ship = Awaited<ReturnType<typeof ship>>;
let annMac: Ship, beaMac: Ship, calMac: Ship;
let fleetId: string;

const day = 86_400_000;
const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;
type Snapshot = { cursor: number; people: Record<string, unknown>[]; topics: { id: string; kind: string; title: string; state: string; unread: boolean; lastCursor: number }[]; events: { cursor: number; topic: string; kind: string; actor: { id: string; mate: boolean } | null; body: Record<string, unknown>; clientId?: string }[] };
const snapshot = async (s: Ship) => (await fleetCommsSnapshot(s, 'harbor-vale')) as unknown as Snapshot;
const crewRoom = async (s: Ship) => (await snapshot(s)).topics.find((t) => t.kind === 'crew_room')!;

async function ship(f: Flow, name: string) {
	const key = newKeyPair().privateKey;
	const device = await gw.store.addHostedDevice(await userId(f), name, publicKeyB64u(key), 'darwin-arm64', '0.53.0');
	return { device, gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup };
}

const refusal = (p: Promise<unknown>) =>
	p.then(
		() => {
			throw new Error('expected a refusal');
		},
		(err: PortalError) => ({ status: err.status, code: err.code })
	);

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	const people: Flow[] = [];
	for (const name of ['Ann', 'Bea', 'Cal']) {
		const f = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
		await acceptInvite(f, `${origin}/invite/${token}`, name);
		people.push(f);
	}
	[ann, bea, cal] = people as [Flow, Flow, Flow];
	annMac = await ship(ann, 'ann-mbp');
	beaMac = await ship(bea, 'bea-thinkpad');
	calMac = await ship(cal, 'cal-air');
	await fleetsCreate(annMac, { kind: 'team', name: 'Harbor & Vale' });
	fleetId = (await gw.store.orgBySlug('harbor-vale'))!.id;
	const home = (await gw.teams.store.bySlug('harbor-vale'))!;
	const { token } = await gw.teams.store.createInvite(home.id, { role: 'member', kind: 'link', address: '', createdBy: await userId(ann) });
	await fleetsJoin(beaMac, { invite: `${origin}/join/${token}` });
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('who reads a fleet’s comms', () => {
	it('answers only its members, as if it weren’t there to anyone else', async () => {
		expect(await refusal(fleetCommsSnapshot(calMac, 'harbor-vale'))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(fleetComms(calMac, 'harbor-vale', 0))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(fleetCommsPost(calMac, 'harbor-vale', { text: 'hello?' }))).toEqual({ status: 404, code: 'not_found' });
	});

	it('is gated on fleet chat: switched off, members are refused too', async () => {
		await gw.entitlements.setOverride(fleetId, 'fleet_chat', { state: 'off', limits: {}, reason: 'test', by: null });
		try {
			expect(await refusal(fleetCommsSnapshot(annMac, 'harbor-vale'))).toEqual({ status: 403, code: 'not_entitled' });
			expect(await refusal(fleetComms(annMac, 'harbor-vale', 0))).toEqual({ status: 403, code: 'not_entitled' });
			expect(await refusal(fleetCommsPost(annMac, 'harbor-vale', { text: 'hello' }))).toEqual({ status: 403, code: 'not_entitled' });
			// Fleetyard's page falls back to getting started.
			const page = await ann.browser.request(`${origin}/fleets/harbor-vale`);
			expect(page.text).not.toContain('data-fleet-comms');
			expect(page.text).toContain('data-getting-started');
		} finally {
			await gw.entitlements.setOverride(fleetId, 'fleet_chat', { state: null, limits: {}, reason: 'test', by: null });
		}
		expect((await snapshot(annMac)).topics[0]).toMatchObject({ kind: 'crew_room', title: 'Crew room', state: 'open' });
	});

	it('shows who is in it, never what they or their machines run', async () => {
		const s = await snapshot(annMac);
		expect(s.people.map((p) => p.name).sort()).toEqual(['Ann', 'Bea']);
		// No tasks, machines or projects: who, their role, and whether they and their first mate are around.
		for (const p of s.people) expect(Object.keys(p).sort()).toEqual(['id', 'login', 'mateAboard', 'name', 'presence', 'role']);
	});
});

describe('posting and catching up', () => {
	it('lands a message once per client id, and catches a reader up from its cursor', async () => {
		const before = (await snapshot(annMac)).cursor;
		const first = await fleetCommsPost(beaMac, 'harbor-vale', { text: 'Morning `all`', clientId: 'bea-0001' });
		const again = await fleetCommsPost(beaMac, 'harbor-vale', { text: 'Morning `all`', clientId: 'bea-0001' });
		expect(first).toMatchObject({ replay: false, event: { kind: 'post', body: { text: 'Morning `all`' }, clientId: 'bea-0001' } });
		expect(again).toMatchObject({ replay: true, event: { cursor: (first.event as { cursor: number }).cursor } });
		const caught = await fleetComms(annMac, 'harbor-vale', before);
		expect(caught).toMatchObject({ snapshotRequired: false, more: false, cursor: (first.event as { cursor: number }).cursor });
		const events = caught.events as Snapshot['events'];
		expect(events).toHaveLength(1);
		// Only the sender sees their own client id.
		expect(events[0]).not.toHaveProperty('clientId');
		expect(events[0]!.actor).toMatchObject({ id: await userId(bea), mate: false });
		// Nothing new after it.
		expect((await fleetComms(annMac, 'harbor-vale', caught.cursor as number)).events).toEqual([]);
	});

	it('sends a reader with no cursor, or one from the future, to a snapshot', async () => {
		expect(await fleetComms(annMac, 'harbor-vale')).toMatchObject({ snapshotRequired: true, events: [] });
		const s = await snapshot(annMac);
		expect(await fleetComms(annMac, 'harbor-vale', s.cursor + 1000)).toMatchObject({ snapshotRequired: true, cursor: s.cursor });
	});

	it('refuses an empty message, a closed topic, an answer outside a question, and another fleet’s topic', async () => {
		expect(await refusal(fleetCommsPost(annMac, 'harbor-vale', { text: '   ' }))).toEqual({ status: 400, code: 'bad_request' });
		expect(await refusal(fleetCommsPost(annMac, 'harbor-vale', { text: 'x'.repeat(4001) }))).toEqual({ status: 400, code: 'bad_request' });
		expect(await refusal(fleetCommsPost(annMac, 'harbor-vale', { text: 'yes', answer: true }))).toEqual({ status: 400, code: 'bad_request' });
		const q = await gw.comms.store.open(fleetId, { kind: 'question', title: 'Where do the deploy keys live?', by: await userId(ann) });
		await gw.comms.store.append(fleetId, { topicId: q.topic.id, kind: 'topic.state', actor: await userId(ann), body: { state: 'answered' }, state: 'answered' });
		expect((await gw.comms.store.topic(fleetId, q.topic.id))!.state).toBe('answered');
		expect(await refusal(fleetCommsPost(beaMac, 'harbor-vale', { text: 'late answer', topic: q.topic.id, answer: true }))).toEqual({ status: 409, code: 'closed' });
		const elsewhere = (await gw.store.personalOrg(await userId(ann))).id;
		const other = await gw.comms.store.open(elsewhere, { kind: 'question', title: 'Not this fleet’s', by: await userId(ann) });
		expect(await refusal(fleetCommsPost(annMac, 'harbor-vale', { text: 'hi', topic: other.topic.id }))).toEqual({ status: 404, code: 'not_found' });
	});

	it('never lets a cloud machine post, though it may read', async () => {
		const cloud = await ship(ann, 'ann-cloud');
		const machine = await gw.store.createHosted({ user_id: await userId(ann), name: 'ann-cloud', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		await gw.hosted.linkDevice(machine.id, cloud.deviceId);
		expect((await snapshot(cloud)).topics.length).toBeGreaterThan(0);
		expect(await refusal(fleetCommsPost(cloud, 'harbor-vale', { text: 'from the cloud' }))).toEqual({ status: 403, code: 'not_allowed' });
	});
});

describe('reading', () => {
	it('keeps how far each person has read each topic, and reads their own posts', async () => {
		expect((await crewRoom(beaMac)).unread).toBe(false);
		const room = await crewRoom(annMac);
		expect(room.unread).toBe(true);
		const read = await fleetCommsRead(annMac, 'harbor-vale', room.id, room.lastCursor + 50);
		// Never past the topic's latest.
		expect(read.topic).toMatchObject({ read: room.lastCursor, unread: false });
		expect((await crewRoom(annMac)).unread).toBe(false);
		// And never back.
		await fleetCommsRead(annMac, 'harbor-vale', room.id, 0);
		expect((await crewRoom(annMac)).unread).toBe(false);
	});
});

describe('PR review requests', () => {
	const gateway = { repo: 'Harbor/Gateway', number: 7, url: 'https://github.com/harbor/gateway/pull/7', title: 'Retry the gateway handshake', add: 40, del: 3, files: 4 };
	type Asked = { opened: boolean; review: string; topic: Snapshot['topics'][number] & { pr?: Record<string, unknown> }; event?: Snapshot['events'][number] };
	const ask = async (s: Ship, pr = gateway) => (await fleetCommsReview(s, 'harbor-vale', pr)) as unknown as Asked;
	const say = async (s: Ship, state: 'open' | 'merged' | 'closed', pr = gateway) => (await fleetCommsReviewState(s, 'harbor-vale', { repo: pr.repo, number: pr.number, state })) as unknown as { changed: boolean; topic: Asked['topic'] };
	const home = async () => (await gw.teams.store.bySlug('harbor-vale'))!;

	it('opens one review topic for a PR, backed by the home team’s review request', async () => {
		const before = (await snapshot(annMac)).cursor;
		const first = await ask(beaMac);
		expect(first).toMatchObject({ opened: true, topic: { kind: 'review', title: gateway.title, state: 'open', unread: false, pr: { repo: 'harbor/gateway', number: 7, url: gateway.url, title: gateway.title, add: 40, del: 3, files: 4 } }, event: { kind: 'review.requested', actor: { id: await userId(bea), mate: false } } });
		const request = (await gw.reviews.store.byPr((await home()).id, 'harbor/gateway', 7))!;
		expect(request).toMatchObject({ id: first.review, author_id: await userId(bea), writer: REVIEW_WRITER, state: 'open' });
		expect((await gw.comms.store.topic(fleetId, first.topic.id))!.review_id).toBe(request.id);
		// The fleet hears it opened, then the PR.
		const heard = (await fleetComms(annMac, 'harbor-vale', before)).events as Snapshot['events'];
		expect(heard.map((e) => e.kind)).toEqual(['topic.opened', 'review.requested']);
		expect((await snapshot(annMac)).topics.find((t) => t.id === first.topic.id)).toMatchObject({ kind: 'review', unread: true, pr: { number: 7 } });
		// Asking again is the same topic, and says nothing new.
		const again = await ask(beaMac);
		expect(again).toMatchObject({ opened: false, review: first.review, topic: { id: first.topic.id } });
		expect(again).not.toHaveProperty('event');
		expect((await snapshot(annMac)).cursor).toBe(first.event!.cursor);
		// One request per PR: someone else asking for it is refused.
		expect(await refusal(ask(annMac))).toEqual({ status: 409, code: 'not_yours' });
	});

	it('follows the PR closed, reopened and merged, said only by whoever asked', async () => {
		const { topic } = await ask(beaMac);
		expect(await refusal(say(annMac, 'merged'))).toEqual({ status: 403, code: 'not_yours' });
		expect(await refusal(say(beaMac, 'merged', { ...gateway, number: 8 }))).toEqual({ status: 404, code: 'not_found' });

		const before = (await snapshot(annMac)).cursor;
		expect(await say(beaMac, 'closed')).toMatchObject({ changed: true, topic: { id: topic.id, state: 'closed' } });
		const heard = (await fleetComms(annMac, 'harbor-vale', before)).events as Snapshot['events'];
		expect(heard).toMatchObject([{ kind: 'topic.state', topic: topic.id, body: { state: 'closed' }, actor: { id: await userId(bea) } }]);
		expect(await refusal(fleetCommsPost(annMac, 'harbor-vale', { text: 'looks good', topic: topic.id }))).toEqual({ status: 409, code: 'closed' });
		// Saying it twice says nothing new.
		expect(await say(beaMac, 'closed')).toMatchObject({ changed: false });
		expect((await snapshot(annMac)).cursor).toBe(heard[0]!.cursor);

		// Asking again for a closed PR opens it again.
		expect(await ask(beaMac)).toMatchObject({ opened: false, topic: { id: topic.id, state: 'open' } });
		expect((await gw.reviews.store.get((await home()).id, (await ask(beaMac)).review))!.state).toBe('open');

		// However the request changes (here, the team's own reviews), the topic follows it.
		await gw.reviews.store.setPrState((await home()).id, (await ask(beaMac)).review, 'merged');
		expect((await gw.comms.store.topic(fleetId, topic.id))!.state).toBe('merged');
		// A merged PR is done.
		expect(await refusal(say(beaMac, 'open'))).toEqual({ status: 409, code: 'closed' });
		expect(await refusal(ask(beaMac))).toEqual({ status: 409, code: 'closed' });
		expect(await say(beaMac, 'merged')).toMatchObject({ changed: false, topic: { state: 'merged' } });
	});

	it('refuses a bad PR, a cloud machine and anyone outside the fleet', async () => {
		expect(await refusal(ask(beaMac, { ...gateway, number: 9, url: 'not a link' }))).toEqual({ status: 422, code: 'invalid_review' });
		expect(await refusal(ask(beaMac, { ...gateway, number: 9, add: -1 }))).toEqual({ status: 422, code: 'invalid_review' });
		expect(await refusal(say(beaMac, 'reverted' as 'open'))).toEqual({ status: 400, code: 'bad_request' });
		const cloud = await ship(bea, 'bea-cloud');
		const machine = await gw.store.createHosted({ user_id: await userId(bea), name: 'bea-cloud', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		await gw.hosted.linkDevice(machine.id, cloud.deviceId);
		expect(await refusal(ask(cloud, { ...gateway, number: 9 }))).toEqual({ status: 403, code: 'not_allowed' });
		expect(await refusal(say(cloud, 'merged'))).toEqual({ status: 403, code: 'not_allowed' });
		expect(await refusal(ask(calMac, { ...gateway, number: 9 }))).toEqual({ status: 404, code: 'not_found' });
		expect(await gw.reviews.store.byPr((await home()).id, 'harbor/gateway', 9)).toBeUndefined();
	});
});

describe('first mates’ verdicts', () => {
	const pr = { repo: 'harbor/ledger', url: 'https://github.com/harbor/ledger/pull/20', title: 'Cap the ledger retry backoff' };
	type Said = { opened?: boolean; replay?: boolean; review: string; topic: Snapshot['topics'][number]; event: Snapshot['events'][number] };
	/** Bea asks the fleet to review a PR of theirs: its open review topic. */
	const opened = async (number: number) => ((await fleetCommsReview(beaMac, 'harbor-vale', { ...pr, number, url: `${pr.url.slice(0, -2)}${number}` })) as unknown as Said).topic.id;
	const askMate = async (s: Ship, topic: string) => (await fleetCommsAsk(s, 'harbor-vale', topic)) as unknown as Said;
	const verdict = async (s: Ship, topic: string, v: Partial<Parameters<typeof fleetCommsVerdict>[3]> = {}) =>
		(await fleetCommsVerdict(s, 'harbor-vale', topic, { verdict: 'approve', summary: 'Safe to ship.', notes: ['The cap is tested.'], ...v } as Parameters<typeof fleetCommsVerdict>[3])) as unknown as Said;
	const reviewer = async (review: string, f: Flow) => {
		const id = await userId(f);
		return (await gw.reviews.store.reviewers([review])).find((r) => r.user_id === id);
	};

	it('takes one verdict per open ask, from the member who asked, and moves their reviewer state', async () => {
		const topic = await opened(20);
		const before = (await snapshot(beaMac)).cursor;
		const asked = await askMate(annMac, topic);
		expect(asked).toMatchObject({ opened: true, event: { kind: 'review.asked', topic, actor: { id: await userId(ann), mate: false } } });
		expect(await reviewer(asked.review, ann)).toMatchObject({ mode: 'crew', state: 'reviewing' });
		// Asking again while the first mate is on it changes nothing.
		expect(await askMate(annMac, topic)).toMatchObject({ opened: false, event: { cursor: asked.event.cursor } });
		expect((await snapshot(beaMac)).cursor).toBe(asked.event.cursor);

		const said = await verdict(annMac, topic, { verdict: 'comments', summary: 'Works, but cap the backoff.', notes: ['Cap it at 30 s.', ' '], clientId: 'verdict-ann-1' });
		expect(said).toMatchObject({ replay: false, event: { kind: 'review.verdict', topic, actor: { id: await userId(ann), mate: true }, body: { verdict: 'comments', summary: 'Works, but cap the backoff.', notes: ['Cap it at 30 s.'], ask: asked.event.cursor } } });
		expect(await reviewer(asked.review, ann)).toMatchObject({ state: 'first_pass' });
		// Everyone hears the ask, then the verdict.
		const heard = (await fleetComms(beaMac, 'harbor-vale', before)).events as Snapshot['events'];
		expect(heard.map((e) => e.kind)).toEqual(['review.asked', 'review.verdict']);

		// Once per ask: a retry answers the first, a second verdict is refused.
		expect(await verdict(annMac, topic, { verdict: 'comments', summary: 'Works, but cap the backoff.', clientId: 'verdict-ann-1' })).toMatchObject({ replay: true, event: { cursor: said.event.cursor } });
		expect(await refusal(verdict(annMac, topic, { verdict: 'approve' }))).toEqual({ status: 409, code: 'not_asked' });
		expect((await snapshot(beaMac)).cursor).toBe(said.event.cursor);

		// Asking again is a new ask, with a verdict of its own.
		expect(await askMate(annMac, topic)).toMatchObject({ opened: true });
		expect(await reviewer(asked.review, ann)).toMatchObject({ state: 'reviewing' });
		await verdict(annMac, topic, { verdict: 'changes', summary: 'The retry still loops forever.' });
		expect(await reviewer(asked.review, ann)).toMatchObject({ state: 'changes_requested' });
		await askMate(annMac, topic);
		await verdict(annMac, topic);
		expect(await reviewer(asked.review, ann)).toMatchObject({ state: 'approved' });
	});

	it('refuses a verdict nobody asked for, from another member, a cloud machine or outside the fleet', async () => {
		const topic = await opened(21);
		await askMate(annMac, topic);
		// Ann asked; Bea's first mate wasn't, and Cal isn't in the fleet.
		expect(await refusal(verdict(beaMac, topic))).toEqual({ status: 409, code: 'not_asked' });
		expect(await refusal(verdict(calMac, topic))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(askMate(calMac, topic))).toEqual({ status: 404, code: 'not_found' });
		// A cloud machine of Ann's may read, but neither asks nor answers for them.
		const cloud = await ship(ann, 'ann-cloud');
		const machine = await gw.store.createHosted({ user_id: await userId(ann), name: 'ann-cloud', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		await gw.hosted.linkDevice(machine.id, cloud.deviceId);
		expect(await refusal(verdict(cloud, topic))).toEqual({ status: 403, code: 'not_allowed' });
		expect(await refusal(askMate(cloud, topic))).toEqual({ status: 403, code: 'not_allowed' });
		// A bad verdict, a secret, the crew room and no such topic.
		expect(await refusal(verdict(annMac, topic, { verdict: 'lgtm' as 'approve' }))).toEqual({ status: 400, code: 'bad_request' });
		expect(await refusal(verdict(annMac, topic, { summary: ' ' }))).toEqual({ status: 400, code: 'bad_request' });
		expect(await refusal(verdict(annMac, topic, { notes: ['1', '2', '3', '4', '5', '6'] }))).toEqual({ status: 400, code: 'bad_request' });
		expect(await refusal(verdict(annMac, topic, { notes: [`Use ghp_${'a'.repeat(36)} to test it.`] }))).toEqual({ status: 422, code: 'looks_secret' });
		expect(await refusal(verdict(annMac, (await crewRoom(annMac)).id))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(askMate(annMac, (await crewRoom(annMac)).id))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(verdict(annMac, '00000000-0000-4000-8000-000000000000'))).toEqual({ status: 404, code: 'not_found' });
		// Nothing above landed: Ann's ask is still open, and answers once.
		expect(await verdict(annMac, topic)).toMatchObject({ replay: false, event: { kind: 'review.verdict' } });
	});

	it('closes asks with the PR: no asking or answering a merged or closed one', async () => {
		const topic = await opened(22);
		await askMate(annMac, topic);
		await fleetCommsReviewState(beaMac, 'harbor-vale', { repo: pr.repo, number: 22, state: 'closed' });
		expect(await refusal(verdict(annMac, topic))).toEqual({ status: 409, code: 'closed' });
		expect(await refusal(askMate(beaMac, topic))).toEqual({ status: 409, code: 'closed' });
	});
});

describe('questions and knowledge', () => {
	type Asked = { replay: boolean; topic: Snapshot['topics'][number]; event: Snapshot['events'][number] };
	type Saved = { topic: Snapshot['topics'][number]; event: Snapshot['events'][number]; state: Snapshot['events'][number]; fact: string; team: { slug: string } };
	const ask = async (s: Ship, title: string, more: { text?: string; clientId?: string } = {}) => (await fleetCommsQuestion(s, 'harbor-vale', { title, ...more })) as unknown as Asked;
	const reply = async (s: Ship, topic: string, text: string, answer?: boolean) => ((await fleetCommsPost(s, 'harbor-vale', { topic, text, answer })) as unknown as { event: Snapshot['events'][number] }).event;
	const save = async (s: Ship, topic: string, answer: number) => (await fleetCommsKnowledge(s, 'harbor-vale', topic, answer)) as unknown as Saved;

	it('opens a question topic, with its detail as the first post, once per client id', async () => {
		const asked = await ask(beaMac, 'Where do  the ledger’s nightly jobs run?', { text: 'Looking for the cron.', clientId: 'bea-question-1' });
		expect(asked).toMatchObject({ replay: false, topic: { kind: 'question', title: 'Where do the ledger’s nightly jobs run?', state: 'open', unread: false }, event: { kind: 'topic.opened', body: { kind: 'question' } } });
		expect(await ask(beaMac, 'Where do the ledger’s nightly jobs run?', { text: 'Looking for the cron.', clientId: 'bea-question-1' })).toMatchObject({ replay: true, topic: { id: asked.topic.id } });
		const s = await snapshot(annMac);
		expect(s.events.filter((e) => e.topic === asked.topic.id).map((e) => [e.kind, e.body.text])).toEqual([['topic.opened', undefined], ['post', 'Looking for the cron.']]);
		expect(await refusal(ask(beaMac, ' '))).toEqual({ status: 400, code: 'bad_request' });
		expect(await refusal(ask(beaMac, 'x'.repeat(201)))).toEqual({ status: 400, code: 'bad_request' });
		expect(await refusal(ask(calMac, 'Am I in?'))).toEqual({ status: 404, code: 'not_found' });
	});

	it('saves an answer to the home team’s Docket as a faq, once, and answers the question', async () => {
		const q = await ask(annMac, 'Why do gateway tokens expire after 15 minutes?');
		const answer = await reply(beaMac, q.topic.id, 'They are short-lived on purpose: a leaked one is useless within the quarter hour.', true);
		const before = (await snapshot(beaMac)).cursor;
		const saved = await save(annMac, q.topic.id, answer.cursor);
		const fact = `faq.${slugOf(q.topic.title)}-${q.topic.id.slice(0, 8)}`;
		expect(saved).toMatchObject({ fact, team: { slug: 'harbor-vale' }, topic: { state: 'answered' }, event: { kind: 'knowledge.saved', body: { fact, title: q.topic.title, answer: answer.cursor, from: 'answer by Bea' } }, state: { kind: 'topic.state', body: { state: 'answered' } } });
		// Everyone hears it saved, then the question answered.
		expect(((await fleetComms(beaMac, 'harbor-vale', before)).events as Snapshot['events']).map((e) => e.kind)).toEqual(['knowledge.saved', 'topic.state']);
		// In Docket as a crew's fact would be: the question, the answer, the question as evidence, and Fleetyard's stamp of who saved it.
		const home = (await gw.teams.store.bySlug('harbor-vale'))!;
		const raw = [...((gw.localDocket as unknown as { dbs: Map<string, { slug: string; docs: Map<string, { raw: string }> }> }).dbs.values())].find((d) => d.slug === home.docket_db)!;
		const doc = [...raw.docs].find(([path]) => path.includes(fact.slice(4)))?.[1].raw ?? '';
		expect(doc).toContain('type: faq');
		expect(doc).toContain('a leaked one is useless within the quarter hour');
		expect(doc).toContain(`${origin}/fleets/harbor-vale?topic=${q.topic.id}`);
		expect(doc).toContain(`:${KNOWLEDGE_WRITER}`);
		// Saved once: the question takes no more saves, or posts.
		expect(await refusal(save(annMac, q.topic.id, answer.cursor))).toEqual({ status: 409, code: 'closed' });
		expect(await refusal(reply(beaMac, q.topic.id, 'One more thing'))).toEqual({ status: 409, code: 'closed' });
	});

	it('stops the Docket filing itself when a hide commits before the save’s serialized turn, even past the save’s own early check', async () => {
		const q = await ask(annMac, 'Does the sweep ever delete something still useful?');
		const answer = await reply(beaMac, q.topic.id, 'Not until a topic is done with, and only past retention.', true);
		// Capture the pre-hide snapshot the save's early check would have seen, then hide for real.
		const beforeHide = (await gw.comms.store.eventOf(fleetId, answer.cursor))!;
		await gw.comms.store.hide(fleetId, answer.cursor, await userId(ann));
		// Make the save's early check see the stale, not-yet-hidden snapshot, as a race would.
		const eventOf = vi.spyOn(gw.comms.store, 'eventOf').mockImplementationOnce(async () => beforeHide);
		try {
			expect(await refusal(save(annMac, q.topic.id, answer.cursor))).toEqual({ status: 409, code: 'hidden' });
		} finally {
			eventOf.mockRestore();
		}
		// Nothing was filed to Docket: the serialized recheck caught it before this.docket.file() ran.
		const home = (await gw.teams.store.bySlug('harbor-vale'))!;
		const raw = [...((gw.localDocket as unknown as { dbs: Map<string, { slug: string; docs: Map<string, { raw: string }> }> }).dbs.values())].find((d) => d.slug === home.docket_db)!;
		expect([...raw.docs].some(([path]) => path.includes(q.topic.id.slice(0, 8)))).toBe(false);
		expect((await snapshot(annMac)).topics.find((t) => t.id === q.topic.id)).toMatchObject({ state: 'open' });
		// The question stays answerable once the hide is accounted for: saving a fresh reply still works.
		const fresh = await reply(beaMac, q.topic.id, 'Here is a reply that was never hidden.', true);
		expect(await save(annMac, q.topic.id, fresh.cursor)).toMatchObject({ topic: { state: 'answered' } });
	});

	it('holds the fleet’s queue for the whole filing: a hide started while it’s in flight waits for the record, not just the check', async () => {
		const q = await ask(annMac, 'Does a hide wait out a save that’s already filing?');
		const answer = await reply(beaMac, q.topic.id, 'It should, if filing and recording are one turn.', true);
		const order: string[] = [];
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const savedPromise = gw.comms.store.saved(
			fleetId,
			q.topic.id,
			await userId(ann),
			answer.cursor,
			async () => {
				order.push('filing-start');
				await gate;
				order.push('filing-end');
				return { ok: true };
			},
			{ fact: 'queue-order-test', title: q.topic.title, team: 'harbor-vale', answer: answer.cursor, from: 'test' }
		);
		await new Promise((r) => setTimeout(r, 10));
		const hidePromise = gw.comms.store.hide(fleetId, answer.cursor, await userId(ann)).then((r) => {
			order.push('hide-done');
			return r;
		});
		release();
		const saved = await savedPromise;
		await hidePromise;
		// The hide only ever ran after filing finished and the knowledge.saved/topic.state record landed.
		expect(order).toEqual(['filing-start', 'filing-end', 'hide-done']);
		expect(saved).toMatchObject({ filed: { ok: true } });
	});

	it('is for whoever asked, whoever answered, or an owner or admin, where the team lets its people file', async () => {
		// Ann (an owner) asks and answers herself: Bea, a member who did neither, may not save it.
		const q = await ask(annMac, 'Which region is the ledger in?');
		const own = await reply(annMac, q.topic.id, 'eu-west-1, beside the processor.');
		expect(await refusal(save(beaMac, q.topic.id, own.cursor))).toEqual({ status: 403, code: 'not_yours' });
		expect(await refusal(save(calMac, q.topic.id, own.cursor))).toEqual({ status: 404, code: 'not_found' });
		// Bea answers too: their own answer is theirs to save, but not where the team keeps crews from filing.
		const bea = await reply(beaMac, q.topic.id, 'The replica is in eu-central-1.', true);
		await gw.entitlements.setOverride(fleetId, 'knowledge.write', { state: 'off', limits: {}, reason: 'test', by: null });
		try {
			expect(await refusal(save(beaMac, q.topic.id, bea.cursor))).toEqual({ status: 403, code: 'not_entitled' });
		} finally {
			await gw.entitlements.setOverride(fleetId, 'knowledge.write', { state: null, limits: {}, reason: 'test', by: null });
		}
		// Only a reply in this question: not the question's own opening, another topic's post, or nothing.
		expect(await refusal(save(beaMac, q.topic.id, q.event.cursor))).toEqual({ status: 404, code: 'not_found' });
		const room = await reply(beaMac, (await crewRoom(beaMac)).id, 'Crew room chatter');
		expect(await refusal(save(beaMac, q.topic.id, room.cursor))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(save(beaMac, (await crewRoom(beaMac)).id, room.cursor))).toEqual({ status: 404, code: 'not_found' });
		// A secret never reaches Docket, and nothing lands.
		const leak = await reply(beaMac, q.topic.id, `Use ghp_${'a'.repeat(36)} to read it.`);
		expect(await refusal(save(beaMac, q.topic.id, leak.cursor))).toEqual({ status: 422, code: 'looks_secret' });
		expect(await save(beaMac, q.topic.id, bea.cursor)).toMatchObject({ topic: { state: 'answered' } });
	});

	it('asks and saves from Fleetyard’s page too, as JSON or the plain form', async () => {
		const base = `${origin}/fleets/harbor-vale/comms`;
		const asked = await ann.browser.request(`${base}/questions`, { method: 'POST', json: { title: 'Who owns the status page?', clientId: 'ann-web-q-0001' } });
		expect(asked.status).toBe(201);
		const topic = JSON.parse(asked.text).topic.id as string;
		const form = await bea.browser.request(base, { method: 'POST', form: { text: 'Platform does, on call rota.', topic, answer: '1' } });
		expect(form.status).toBe(303);
		const answer = (await snapshot(annMac)).events.filter((e) => e.topic === topic && e.kind === 'post').at(-1)!;
		expect(answer.body).toEqual({ text: 'Platform does, on call rota.', answer: true });
		const page = await ann.browser.request(`${origin}/fleets/harbor-vale?topic=${topic}`);
		expect(page.text).toContain(`action="/fleets/harbor-vale/comms/${topic}/knowledge"`);
		const saved = await ann.browser.request(`${base}/${topic}/knowledge`, { method: 'POST', form: { answer: String(answer.cursor) } });
		expect(saved.status).toBe(303);
		expect(saved.location).toBe(`${origin}/fleets/harbor-vale?topic=${topic}`);
		expect((await snapshot(annMac)).topics.find((t) => t.id === topic)).toMatchObject({ state: 'answered' });
		expect((await ann.browser.request(`${base}/${topic}/knowledge`, { method: 'POST', json: { answer: answer.cursor } })).status).toBe(409);
		expect((await cal.browser.request(`${base}/questions`, { method: 'POST', json: { title: 'x' } })).status).toBe(404);
	});

	it('never lets a cloud machine ask a question or save an answer, though it may read', async () => {
		const q = await ask(annMac, 'Does the cache warm itself on deploy?');
		const answer = await reply(beaMac, q.topic.id, 'Yes, a warm-up job runs after rollout.', true);
		const cloud = await ship(ann, 'ann-cloud-q');
		const machine = await gw.store.createHosted({ user_id: await userId(ann), name: 'ann-cloud-q', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		await gw.hosted.linkDevice(machine.id, cloud.deviceId);
		expect((await snapshot(cloud)).topics.length).toBeGreaterThan(0);
		expect(await refusal(ask(cloud, 'Can an agent ask this?'))).toEqual({ status: 403, code: 'not_allowed' });
		expect(await refusal(save(cloud, q.topic.id, answer.cursor))).toEqual({ status: 403, code: 'not_allowed' });
		expect(await save(annMac, q.topic.id, answer.cursor)).toMatchObject({ topic: { state: 'answered' } });
	});
});

describe('retention', () => {
	it('drops old crew-room talk and done-with topics, keeps open ones, and sends a reader behind it to a snapshot', async () => {
		const store = gw.comms.store;
		const me = await userId(ann);
		const old = store.now() - 100 * day;
		const room = await store.crewRoom(fleetId);
		const stale = (await store.append(fleetId, { topicId: room.id, kind: 'post', actor: me, body: { text: 'long ago' }, at: old }))!.event;
		const merged = await store.open(fleetId, { kind: 'review', title: 'An old PR', by: me, at: old });
		await store.append(fleetId, { topicId: merged.topic.id, kind: 'topic.state', actor: me, body: { state: 'merged' }, state: 'merged', at: old });
		const open = await store.open(fleetId, { kind: 'question', title: 'An old question nobody answered', by: me, at: old });
		const fresh = (await store.append(fleetId, { topicId: room.id, kind: 'post', actor: me, body: { text: 'today' } }))!.event;

		await store.sweep(async () => RETENTION_DAYS);
		const left = new Set((await store.since(fleetId, 0, 1000)).map((e) => e.cursor));
		expect(left.has(stale.cursor)).toBe(false);
		expect(left.has(fresh.cursor)).toBe(true);
		expect(left.has(open.event.cursor)).toBe(true);
		expect(await store.topic(fleetId, merged.topic.id)).toBeUndefined();
		expect(await store.topic(fleetId, open.topic.id)).toMatchObject({ state: 'open' });
		expect(await store.swept(fleetId)).toBeGreaterThanOrEqual(stale.cursor);
		// A reader that last saw something before what was dropped starts again from a snapshot.
		expect(await fleetComms(annMac, 'harbor-vale', stale.cursor - 1)).toMatchObject({ snapshotRequired: true });
		expect(await fleetComms(annMac, 'harbor-vale', fresh.cursor)).toMatchObject({ snapshotRequired: false });
	});
});

describe('Fleetyard’s page', () => {
	it('is the fleet’s comms, with each topic by its link, and getting started a page of its own', async () => {
		await fleetCommsPost(beaMac, 'harbor-vale', { text: 'Anyone seen the staging certs?' });
		const page = await ann.browser.request(`${origin}/fleets/harbor-vale`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('data-fleet-comms');
		expect(page.text).toContain('Anyone seen the staging certs?');
		expect(page.text).toContain('Morning <code>all</code>');
		expect(page.text).toContain('href="/fleets/harbor-vale/start"');
		const q = (await snapshot(annMac)).topics.find((t) => t.title === 'An old question nobody answered')!;
		expect(page.text).toContain(`href="/fleets/harbor-vale?topic=${q.id}"`);
		const opened = await ann.browser.request(`${origin}/fleets/harbor-vale?topic=${q.id}`);
		expect(opened.text).toContain(`data-current="${q.id}"`);
		expect(opened.text).toContain('data-pane="topic"');
		expect((await ann.browser.request(`${origin}/fleets/harbor-vale/start`)).text).toContain('data-getting-started');
		expect((await cal.browser.request(`${origin}/fleets/harbor-vale`)).status).toBe(404);
	});

	it('hands its <fleet-comms> element the view as JSON: from scratch, or after a cursor, members only', async () => {
		const page = await ann.browser.request(`${origin}/fleets/harbor-vale`);
		expect(page.text).toContain('<fleet-comms data-base="/fleets/harbor-vale"');
		expect(page.text).toContain('<script type="module" src="/static/fleet-comms.js"></script>');
		const snap = await ann.browser.request(`${origin}/fleets/harbor-vale/comms/snapshot`, { headers: { accept: 'application/json' } });
		expect(snap.status).toBe(200);
		const s = JSON.parse(snap.text) as Snapshot & { me: string };
		expect(s.me).toBe(await userId(ann));
		expect(s.topics[0]!.kind).toBe('crew_room');
		const posted = await fleetCommsPost(beaMac, 'harbor-vale', { text: 'Caught by the element.' });
		const since = JSON.parse((await ann.browser.request(`${origin}/fleets/harbor-vale/comms?after=${s.cursor}`, { headers: { accept: 'application/json' } })).text);
		expect(since.events.map((e: { cursor: number }) => e.cursor)).toContain((posted as { event: { cursor: number } }).event.cursor);
		expect(JSON.parse((await ann.browser.request(`${origin}/fleets/harbor-vale/comms`, { headers: { accept: 'application/json' } })).text)).toMatchObject({ snapshotRequired: true });
		expect((await cal.browser.request(`${origin}/fleets/harbor-vale/comms/snapshot`)).status).toBe(404);
		await gw.entitlements.setOverride(fleetId, 'fleet_chat', { state: 'off', limits: {}, reason: 'test', by: null });
		try {
			expect((await ann.browser.request(`${origin}/fleets/harbor-vale/comms/snapshot`)).status).toBe(403);
		} finally {
			await gw.entitlements.setOverride(fleetId, 'fleet_chat', { state: null, limits: {}, reason: 'test', by: null });
		}
		const css = await ann.browser.request(`${origin}/static/fleet-comms.css`);
		expect(css.status).toBe(200);
		const script = await ann.browser.request(`${origin}/static/fleet-comms.js`);
		expect(script.status).toBe(200);
		expect(script.headers['content-type']).toMatch(/javascript/);
		expect(script.body.length).toBeGreaterThan(0);
	});
});

type Msg = Record<string, any>;

/** A browser's live socket to Harbor & Vale, with what it has heard. */
async function live(f: Flow | undefined, after?: number, from = origin) {
	const url = `${origin.replace(/^http/, 'ws')}/fleets/harbor-vale/comms/live${after === undefined ? '' : `?after=${after}`}`;
	const ws: WebSocket = f ? f.browser.websocket(url, [], from) : (new (await import('ws')).WebSocket(url, { origin: from, lookup: loopbackLookup } as never) as WebSocket);
	const heard: Msg[] = [];
	let wake = () => {};
	ws.on('message', (d) => {
		heard.push(JSON.parse(String(d)));
		wake();
	});
	await new Promise<void>((resolve, reject) => {
		ws.once('open', () => resolve());
		ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
		ws.once('error', reject);
	});
	/** The next message this matches, dropping the ones before it. */
	const next = async (match: (m: Msg) => boolean, ms = 5000): Promise<Msg> => {
		const deadline = Date.now() + ms;
		for (;;) {
			const i = heard.findIndex(match);
			if (i >= 0) return heard.splice(0, i + 1).at(-1)!;
			const left = deadline - Date.now();
			if (left <= 0) throw new Error(`nothing matched; heard ${JSON.stringify(heard.map((m) => m.t))}`);
			await new Promise<void>((r) => {
				const t = setTimeout(r, left);
				wake = () => {
					clearTimeout(t);
					r();
				};
			});
		}
	};
	return { ws, heard, next, close: () => ws.close() };
}

const refusedWith = (p: Promise<unknown>) =>
	p.then(
		() => 'opened',
		(err: Error) => err.message
	);

describe('live on Fleetyard', () => {
	it('opens only from Fleetyard’s own origin, signed in, for the fleet’s members', async () => {
		expect(await refusedWith(live(ann, undefined, 'https://evil.example'))).toBe('HTTP 403');
		expect(await refusedWith(live(undefined))).toBe('HTTP 401');
		expect(await refusedWith(live(cal))).toBe('HTTP 404');
	});

	it('catches a browser up from its cursor, then sends each event once as it lands', async () => {
		const from = (await snapshot(annMac)).cursor;
		const missed = await fleetCommsPost(beaMac, 'harbor-vale', { text: 'While you were out', clientId: 'bea-live-1' });
		const sock = await live(ann, from);
		try {
			const caught = await sock.next((m) => m.t === 'events');
			expect(caught.events.map((e: Msg) => e.body.text)).toEqual(['While you were out']);
			// Only the sender sees their own client id.
			expect(caught.events[0]).not.toHaveProperty('clientId');
			const ready = await sock.next((m) => m.t === 'live');
			expect(ready.cursor).toBe((missed.event as Msg).cursor);
			const landed = await fleetCommsPost(beaMac, 'harbor-vale', { text: 'And now, live' });
			const heard = await sock.next((m) => m.t === 'event');
			expect(heard.event).toMatchObject({ cursor: (landed.event as Msg).cursor, kind: 'post', body: { text: 'And now, live' } });
			// A retry lands nothing, so nothing more is sent.
			await fleetCommsPost(beaMac, 'harbor-vale', { text: 'While you were out', clientId: 'bea-live-1' });
			await new Promise((r) => setTimeout(r, 150));
			expect(sock.heard.filter((m) => m.t === 'event' || m.t === 'events')).toEqual([]);
		} finally {
			sock.close();
		}
	});

	it('sends a snapshot to a browser with no cursor, or one from the future', async () => {
		for (const after of [undefined, 10_000_000]) {
			const sock = await live(ann, after);
			try {
				const snap = await sock.next((m) => m.t === 'snapshot');
				expect(snap.topics[0]).toMatchObject({ kind: 'crew_room' });
				expect(snap.cursor).toBe((await snapshot(annMac)).cursor);
				await sock.next((m) => m.t === 'live');
			} finally {
				sock.close();
			}
		}
	});

	it('posts from Fleetyard’s page once per client id, to everyone listening', async () => {
		const sock = await live(bea, (await snapshot(beaMac)).cursor);
		try {
			await sock.next((m) => m.t === 'live');
			const url = `${origin}/fleets/harbor-vale/comms`;
			const first = await ann.browser.request(url, { method: 'POST', json: { text: 'From the web', clientId: 'ann-web-0001' } });
			const again = await ann.browser.request(url, { method: 'POST', json: { text: 'From the web', clientId: 'ann-web-0001' } });
			expect(first.status).toBe(201);
			expect(JSON.parse(again.text)).toMatchObject({ replay: true, event: { cursor: JSON.parse(first.text).event.cursor } });
			expect((await sock.next((m) => m.t === 'event')).event).toMatchObject({ body: { text: 'From the web' }, actor: { id: await userId(ann) } });
			// The plain form goes back to the topic; a bad one says why.
			const form = await ann.browser.request(url, { method: 'POST', form: { text: 'No script here', topic: '' } });
			expect(form.status).toBe(303);
			expect(form.location).toBe(`${origin}/fleets/harbor-vale`);
			expect((await ann.browser.request(url, { method: 'POST', json: { text: ' ' } })).status).toBe(400);
			// Not from another site, and not to someone outside the fleet.
			expect((await ann.browser.request(url, { method: 'POST', json: { text: 'x' }, origin: 'https://evil.example' })).status).toBe(403);
			expect((await cal.browser.request(url, { method: 'POST', json: { text: 'x' } })).status).toBe(404);
		} finally {
			sock.close();
		}
	});

	it('shows who is around, heads down or away, and nothing they run', async () => {
		const presenceOf = (m: Msg, id: string) => m.people.find((p: Msg) => p.id === id);
		const annId = await userId(ann);
		const beaId = await userId(bea);
		const sock = await live(ann, (await snapshot(annMac)).cursor);
		try {
			const ready = await sock.next((m) => m.t === 'live');
			// Ann has the fleet open; Bea's computer isn't connected and she has no window open.
			expect(presenceOf(ready, annId)).toMatchObject({ presence: 'around', mateAboard: false });
			expect(presenceOf(ready, beaId)).toMatchObject({ presence: 'away' });
			for (const p of ready.people) expect(Object.keys(p).sort()).toEqual(['id', 'login', 'mateAboard', 'name', 'presence', 'role']);

			const beaSock = await live(bea, (await snapshot(beaMac)).cursor);
			expect(presenceOf(await sock.next((m) => m.t === 'presence' && presenceOf(m, beaId).presence === 'around'), beaId).presence).toBe('around');
			const r = await bea.browser.request(`${origin}/fleets/harbor-vale/comms/heads-down`, { method: 'POST', json: { on: true } });
			expect(JSON.parse(r.text)).toMatchObject({ headsDown: true });
			await sock.next((m) => m.t === 'presence' && presenceOf(m, beaId).presence === 'heads_down');
			expect((await ann.browser.request(`${origin}/fleets/harbor-vale`)).text).toContain(`data-person="${beaId}" data-presence="heads_down"`);
			await bea.browser.request(`${origin}/fleets/harbor-vale/comms/heads-down`, { method: 'POST', json: { on: false } });
			await sock.next((m) => m.t === 'presence' && presenceOf(m, beaId).presence === 'around');
			beaSock.close();
			await sock.next((m) => m.t === 'presence' && presenceOf(m, beaId).presence === 'away');
		} finally {
			sock.close();
		}
	});

	it('clears a topic’s unread dot in a person’s other windows when they read it', async () => {
		await fleetCommsPost(beaMac, 'harbor-vale', { text: 'Unread for Ann' });
		const room = await crewRoom(annMac);
		expect(room.unread).toBe(true);
		const other = await live(ann, room.lastCursor);
		const bystander = await live(bea, room.lastCursor);
		try {
			await other.next((m) => m.t === 'live');
			await bystander.next((m) => m.t === 'live');
			const r = await ann.browser.request(`${origin}/fleets/harbor-vale/comms/read`, { method: 'POST', json: { topic: room.id, cursor: room.lastCursor } });
			expect(r.status).toBe(200);
			expect(await other.next((m) => m.t === 'read')).toEqual({ t: 'read', topic: room.id, cursor: room.lastCursor });
			await new Promise((r) => setTimeout(r, 150));
			expect(bystander.heard.filter((m) => m.t === 'read')).toEqual([]);
		} finally {
			other.close();
			bystander.close();
		}
	});
});
