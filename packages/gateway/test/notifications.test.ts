// Fleet notifications (docs/notifications.md): rules turning an event into cards for the fleet's people,
// the GitHub preset's signature and normalised events, and, through the gateway, a member sending one,
// each recipient's own state (dismiss, undo, hand to Firstmate, clear), who may send what, a fleet rule
// over members' ship events, and a GitHub delivery routed to the requested reviewer.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import {
	fleetNotifications,
	fleetNotificationsClear,
	fleetNotificationsSent,
	fleetNotificationState,
	fleetNotify,
	fleetShipEvents,
	fleetsCreate,
	fleetsJoin
} from '../src/connector/fleets.js';
import type { PortalError } from '../src/connector/portal.js';
import { checkGithubSignature, githubKind, githubSample, githubSignature, normaliseGithub } from '../src/events/github.js';
import type { NormalEvent, Notification } from '../src/notify/model.js';
import { plan, type Rule, type RoutePerson } from '../src/notify/rules.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

const SEAL_KEY = 'test-seal-key-0123456789abcdef0123456789';

const rule = (o: Partial<Rule>): Rule => ({
	id: 'sr_aaaaaaaa',
	org_id: 'org',
	source_id: 'src',
	name: 'Review requested → requested reviewers',
	on: 'github.pull_request.review_requested',
	filter: {},
	as: 'review',
	title: null,
	body: null,
	to: { requested_reviewers: true },
	else: null,
	send: 'auto',
	enabled: true,
	made_by: null,
	made_at: 0,
	fired: 0,
	last_fired_at: null,
	...o
});

const people: RoutePerson[] = [
	{ user_id: 'u-ann', name: 'Ann', github_login: 'ann', role: 'owner', reachable: true },
	{ user_id: 'u-bea', name: 'Bea', github_login: 'bea', role: 'member', reachable: true },
	{ user_id: 'u-cal', name: 'Cal', github_login: 'cal', role: 'member', reachable: false },
	{ user_id: 'u-dee', name: 'Dee', github_login: null, role: 'member', reachable: true }
];
const ctx = { people, teams: new Map([['platform', new Set(['u-bea', 'u-dee'])]]) };

/** A GitHub delivery's normalised event, from the canned sample. */
function event(kind: string, cast: { author: string; reviewer: string; conclusion?: 'failure' | 'success' }): NormalEvent {
	const s = githubSample(kind, { repo: 'example/tidepool', ...cast })!;
	return { id: 'd-1', kind, at: 1, source: { id: 'src', name: 'tidepool repo', preset: 'github' }, ...normaliseGithub(kind, s.payload) };
}

describe('planning an event against a fleet’s rules', () => {
	it('reaches the requested reviewer by their GitHub login, with the kind’s title and actions', () => {
		const p = plan(event('github.pull_request.review_requested', { author: 'ann', reviewer: 'bea' }), [rule({})], ctx);
		expect(p.rules).toEqual([expect.objectContaining({ matched: true })]);
		expect(p.sends[0]).toMatchObject({
			kind: 'review',
			title: 'ann asks you to review example/tidepool#41',
			body: 'feat: shareable album links',
			recipients: [{ id: 'u-bea', name: 'Bea', login: 'bea', via: 'requested reviewer @bea' }],
			about: { pr: { url: 'https://github.com/example/tidepool/pull/41', repo: 'example/tidepool', number: 41 } }
		});
		// A fleet source has no member's ship to reply to.
		expect(p.sends[0]!.actions.map((a) => a.kind)).toEqual(['hand_to_firstmate', 'open']);
	});

	it('says a login no member has notifies nobody, and falls back to the rule’s else', () => {
		const p = plan(event('github.pull_request.review_requested', { author: 'bea', reviewer: 'kwame-contract' }), [rule({ else: { role: 'admin' } })], ctx);
		expect(p.sends[0]).toMatchObject({ usedElse: true, unmatched: ['kwame-contract'], recipients: [{ id: 'u-ann', via: 'the fleet’s managers' }] });
		expect(p.sends[0]!.skipped).toContainEqual({ name: '@kwame-contract', why: 'No one in this fleet has that GitHub login.' });
	});

	it('never reaches whoever did it through everyone, and skips who has no fleet chat, saying why', () => {
		const p = plan(event('github.release.published', { author: 'ann', reviewer: 'bea' }), [rule({ on: 'github.release.published', as: 'fyi', to: { fleet: true } })], ctx);
		expect(p.sends[0]!.recipients.map((r) => r.id)).toEqual(['u-ann', 'u-dee']);
		expect(p.sends[0]!.skipped).toEqual([
			{ name: 'Bea', why: 'They did it: everyone, a role or a team never reaches whoever did it.' },
			{ name: 'Cal', why: 'Fleet chat is off for them.' }
		]);
		expect(p.sends[0]!.actions.map((a) => a.kind)).toEqual(['open']);
	});

	it('gives the near miss of a filter, and reaches each person once per event', () => {
		const failed = rule({ id: 'sr_failed00', on: 'github.workflow_run.completed', as: 'alert', filter: { conclusion: ['failure'] }, to: { actor: true }, title: '{run.name} failed on {run.branch}' });
		const passed = plan(event('github.workflow_run.completed', { author: 'bea', reviewer: 'ann', conclusion: 'success' }), [failed], ctx);
		expect(passed.rules[0]).toMatchObject({ matched: false, why: 'Filter: conclusion is failure, but it is success.' });
		expect(passed.sends).toEqual([]);
		const team = rule({ id: 'sr_team0000', on: 'github.workflow_run.completed', as: 'fyi', to: { team: 'platform' } });
		const p = plan(event('github.workflow_run.completed', { author: 'ann', reviewer: 'cal' }), [failed, team], ctx);
		expect(p.sends[0]).toMatchObject({ title: 'CI failed on share-links', recipients: [{ id: 'u-ann', via: 'did it on GitHub @ann' }] });
		expect(p.sends[1]!.recipients.map((r) => r.id)).toEqual(['u-bea', 'u-dee']);
	});
});

describe('the GitHub preset', () => {
	const body = Buffer.from('{"action":"opened"}');

	it('checks X-Hub-Signature-256 on the raw bytes, with the current or previous secret', () => {
		expect(checkGithubSignature(githubSignature('s1', body), body, ['s1'])).toBe('ok');
		expect(checkGithubSignature(githubSignature('s1', body), body, ['s0', 's1'])).toBe('ok');
		expect(checkGithubSignature(githubSignature('s2', body), body, ['s1'])).toBe('bad');
		expect(checkGithubSignature(githubSignature('s1', body), Buffer.from('{"action":"closed"}'), ['s1'])).toBe('bad');
		for (const h of [undefined, '', 'sha1=00', `sha256=${'z'.repeat(64)}`]) expect(checkGithubSignature(h, body, ['s1'])).toBe('bad');
	});

	it('names its kinds from the event and action, and keeps only named fields, none like a secret', () => {
		expect(githubKind('pull_request', { action: 'review_requested' })).toBe('github.pull_request.review_requested');
		expect(githubKind('ping', {})).toBe('github.ping');
		expect(githubKind('push', {})).toBe('github.push');
		expect(githubKind('Bad Event', {})).toBeUndefined();
		const n = normaliseGithub('github.pull_request.opened', {
			action: 'opened',
			pull_request: { number: 7, title: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789', html_url: 'https://github.com/a/b/pull/7', user: { login: 'ann' }, body: 'a long description' },
			repository: { full_name: 'A/B' },
			sender: { login: 'ann' }
		});
		expect(n).toEqual({ actor: { login: 'ann' }, body: { repo: 'a/b', pr: { number: 7, url: 'https://github.com/a/b/pull/7', author: 'ann' } } });
	});
});

describe('through the gateway', () => {
	let gw: Gateway;
	let origin: string;
	type Ship = Awaited<ReturnType<typeof ship>>;
	let ann: Flow, bea: Flow, cal: Flow;
	let annMac: Ship, beaMac: Ship, calMac: Ship;
	let orgId: string;
	const FLEET = 'tidepool-crew';
	const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;
	async function ship(f: Flow, name: string) {
		const key = newKeyPair().privateKey;
		const device = await gw.store.addHostedDevice(await userId(f), name, publicKeyB64u(key), 'darwin-arm64', '0.57.0');
		return { device, gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup };
	}
	const refusal = (p: Promise<unknown>) =>
		p.then(
			() => {
				throw new Error('expected a refusal');
			},
			(err: PortalError) => ({ status: err.status, code: err.code })
		);
	type Page = { notifications: Notification[]; seq: number; more: boolean };
	const inbox = async (s: Ship, after?: number) => (await fleetNotifications(s, FLEET, after)) as unknown as Page;
	/** Waits for what a comms event sets off after it commits. */
	async function eventually<T>(fn: () => Promise<T | undefined>): Promise<T> {
		for (let i = 0; i < 50; i++) {
			const v = await fn();
			if (v !== undefined) return v;
			await new Promise((r) => setTimeout(r, 40));
		}
		throw new Error('it never happened');
	}

	beforeAll(async () => {
		const port = await freePort();
		origin = `http://whc.test:${port}`;
		gw = await createGateway(
			loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local', WHC_HOOKS_HOST: 'hooks.whc.test', WHC_HOOKS_SEAL_KEY: SEAL_KEY }),
			{ localLookup: loopbackLookup }
		);
		await gw.listen(port, '127.0.0.1');
		const flows: Flow[] = [];
		for (const name of ['Ann', 'Bea', 'Cal']) {
			const f = newFlow(origin, loopbackLookup);
			const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
			await acceptInvite(f, `${origin}/invite/${token}`, name);
			flows.push(f);
		}
		[ann, bea, cal] = flows as [Flow, Flow, Flow];
		annMac = await ship(ann, 'ann-mbp');
		beaMac = await ship(bea, 'bea-thinkpad');
		calMac = await ship(cal, 'cal-air');
		await fleetsCreate(annMac, { kind: 'team', name: 'Tidepool crew' });
		const home = (await gw.teams.store.bySlug(FLEET))!;
		const { token } = await gw.teams.store.createInvite(home.id, { role: 'member', kind: 'link', address: '', createdBy: await userId(ann) });
		await fleetsJoin(beaMac, { invite: `${origin}/join/${token}` });
		orgId = (await gw.store.orgBySlug(FLEET))!.id;
	}, 60_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('sends a note by hand to a member, whose state is their own: dismiss, undo, hand to Firstmate', async () => {
		const sent = (await fleetNotify(annMac, FLEET, { clientId: 'ann-note-0001', kind: 'note', to: { people: [bea.login] }, title: 'Can you look at the payouts flake?', body: 'It fails one run in ten.', source: { via: 'manual' } })) as unknown as {
			notification: { id: string; source: Record<string, unknown> };
			recipients: number;
			replay: boolean;
		};
		expect(sent).toMatchObject({ recipients: 1, replay: false, notification: { source: { type: 'member', via: 'manual', member: { name: 'Ann' }, ship: { name: 'ann-mbp' } } } });
		// The same client id answers the first.
		expect(await fleetNotify(annMac, FLEET, { clientId: 'ann-note-0001', kind: 'note', to: { people: [bea.login] }, title: 'again', source: { via: 'manual' } })).toMatchObject({ replay: true, notification: { id: sent.notification.id } });

		const mine = await inbox(beaMac);
		const card = mine.notifications.find((n) => n.id === sent.notification.id)!;
		expect(card).toMatchObject({ kind: 'note', state: 'open', title: 'Can you look at the payouts flake?', actions: [{ kind: 'reply', label: 'Reply to Ann' }] });
		// Nobody else has it, not even its sender.
		expect((await inbox(annMac)).notifications.some((n) => n.id === card.id)).toBe(false);

		const dismissed = (await fleetNotificationState(beaMac, FLEET, card.id, { state: 'dismissed' })) as unknown as { notification: Notification };
		expect(dismissed.notification).toMatchObject({ state: 'dismissed' });
		expect(dismissed.notification.seq).toBeGreaterThan(card.seq);
		// Catching up from the seq it had sees the change, once.
		expect((await inbox(beaMac, card.seq)).notifications.map((n) => [n.id, n.state])).toEqual([[card.id, 'dismissed']]);
		await fleetNotificationState(beaMac, FLEET, card.id, { state: 'open' });
		await fleetNotificationState(beaMac, FLEET, card.id, { state: 'handed_to_firstmate', task: { id: 'fm-payouts-flake', title: 'Payouts flake' } });
		const handed = (await inbox(beaMac)).notifications.find((n) => n.id === card.id)!;
		expect(handed).toMatchObject({ state: 'handed_to_firstmate', task: { id: 'fm-payouts-flake', title: 'Payouts flake' } });

		// The sender sees who handed it on, and nothing else about them.
		const out = (await fleetNotificationsSent(annMac, FLEET)) as unknown as { sent: { id: string; recipients: Record<string, unknown>[] }[] };
		expect(out.sent.find((s) => s.id === card.id)!.recipients).toEqual([{ id: await userId(bea), name: 'Bea', login: bea.login, handed: true }]);
		// Someone else's copy isn't theirs to change.
		expect(await refusal(fleetNotificationState(annMac, FLEET, card.id, { state: 'dismissed' }))).toEqual({ status: 404, code: 'not_found' });
	});

	it('clears up to the seq the thread shows, leaving one that came after open', async () => {
		const send = (title: string) => fleetNotify(annMac, FLEET, { kind: 'fyi', to: { people: [bea.login] }, title, source: { via: 'manual' } });
		await send('Release 2.3 is out');
		const shown = (await inbox(beaMac)).seq;
		await send('Release 2.4 is out');
		expect(await fleetNotificationsClear(beaMac, FLEET, shown)).toMatchObject({ cleared: 1 });
		const open = (await inbox(beaMac)).notifications.filter((n) => n.state === 'open').map((n) => n.title);
		expect(open).toEqual(['Release 2.4 is out']);
	});

	it('sends only within the fleet, never a secret, and within its limits', async () => {
		const base = { kind: 'note', title: 'Hello', source: { via: 'manual' } };
		// Cal isn't in the fleet: as if it weren't there, to him, and not someone to send to.
		expect(await refusal(fleetNotify(calMac, FLEET, { ...base, to: { fleet: true } }))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(fleetNotifications(calMac, FLEET))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(fleetNotify(annMac, FLEET, { ...base, to: { people: [cal.login] } }))).toEqual({ status: 422, code: 'bad_recipients' });
		expect(await refusal(fleetNotify(annMac, FLEET, { ...base, to: { team: 'no-such-team' } }))).toEqual({ status: 422, code: 'bad_recipients' });
		expect(await refusal(fleetNotify(annMac, FLEET, { ...base, to: { fleet: true }, title: 'key ghp_abcdefghijklmnopqrstuvwxyz0123456789' }))).toEqual({ status: 422, code: 'looks_secret' });
		expect(await refusal(fleetNotify(annMac, FLEET, { ...base, kind: 'verdict', to: { fleet: true } }))).toEqual({ status: 400, code: 'bad_request' });
		// At most 5 an hour to everyone in the fleet.
		for (let i = 0; i < 5; i++) await fleetNotify(beaMac, FLEET, { ...base, to: { fleet: true }, title: `All hands ${i}` });
		expect(await refusal(fleetNotify(beaMac, FLEET, { ...base, to: { fleet: true } }))).toEqual({ status: 429, code: 'limited' });
		// Everyone is everyone but whoever sent it.
		expect((await inbox(beaMac)).notifications.some((n) => n.title.startsWith('All hands'))).toBe(false);
		expect((await inbox(annMac)).notifications.filter((n) => n.title.startsWith('All hands'))).toHaveLength(5);
	});

	it('names only the sender’s own ship’s events, sent from a ship in the fleet', async () => {
		const task = { id: 'tp-share-links', title: 'Shareable album links', project: 'tidepool' };
		const pr = { url: 'https://github.com/example/tidepool/pull/41', repo: 'example/tidepool', number: 41, title: 'feat: shareable album links' };
		await fleetShipEvents(annMac, FLEET, [{ id: 'ann-pr-0001', kind: 'ship.pr.raised', task, pr }]);
		const n = { kind: 'review', to: { people: [bea.login] }, title: 'Ann asks for your review', about: { task, pr }, source: { via: 'rule', event: { id: 'ann-pr-0001', kind: 'ship.pr.raised' }, rule: { id: 'r_7d2k', name: 'PRs → Bea' } } };
		const sent = (await fleetNotify(annMac, FLEET, n)) as unknown as { notification: { source: { type: string; event: { cursor: number } } } };
		expect(sent.notification.source).toMatchObject({ type: 'ship', event: { id: 'ann-pr-0001', kind: 'ship.pr.raised', cursor: expect.any(Number) } });
		// Bea can't send it as hers: it was Ann's ship's.
		expect(await refusal(fleetNotify(beaMac, FLEET, { ...n, to: { people: [ann.login] } }))).toEqual({ status: 404, code: 'not_found' });
		// Asking for the same PR again folds into the one Bea has open.
		await fleetNotify(annMac, FLEET, { ...n, source: { via: 'manual' } });
		const reviews = (await inbox(beaMac)).notifications.filter((x) => x.kind === 'review' && x.state === 'open');
		expect(reviews).toHaveLength(1);
		expect(reviews[0]!.alsoFrom).toEqual([expect.objectContaining({ via: 'manual' })]);
	});

	it('runs the fleet’s rules over members’ ship events, and a task moving on ends its waiting card', async () => {
		await gw.notify.rules.create(
			orgId,
			{ source_id: null, name: 'Blocked tasks → managers', on: 'ship.task.waiting', filter: {}, as: 'waiting', title: null, body: null, to: { role: 'admin' }, else: null, enabled: true },
			await userId(ann)
		);
		const task = { id: 'bea-refunds-01', title: 'Refund retries', project: 'tidepool' };
		await fleetShipEvents(beaMac, FLEET, [{ id: 'bea-wait-0001', kind: 'ship.task.waiting', task, waiting: { why: 'Needs the staging API key.' } }]);
		const card = await eventually(async () => (await inbox(annMac)).notifications.find((n) => n.kind === 'waiting'));
		expect(card).toMatchObject({
			state: 'open',
			title: 'Bea is blocked on Refund retries',
			body: 'Needs the staging API key.',
			source: { type: 'ship', member: { name: 'Bea' }, ship: { name: 'bea-thinkpad' }, via: 'rule', rule: { name: 'Blocked tasks → managers' } },
			about: { task }
		});
		await fleetShipEvents(beaMac, FLEET, [{ id: 'bea-step-0001', kind: 'ship.task.step', task, step: 'Building' }]);
		await eventually(async () => ((await inbox(annMac)).notifications.find((n) => n.id === card.id)?.state === 'expired' ? true : undefined));
		expect(await refusal(fleetNotificationState(annMac, FLEET, card.id, { state: 'dismissed' }))).toEqual({ status: 409, code: 'expired' });
	});

	it('routes a signed GitHub delivery to the requested reviewer, keeping only its normalised event', async () => {
		const events = gw.events!;
		const { source, secret } = await events.store.create(orgId, { preset: 'github', name: 'tidepool repo', accept: { kinds: ['github.*'] }, limits: { per_minute: 600, day_share: 50, max_kib: 1024 }, createdBy: await userId(ann) });
		await gw.notify.rules.create(orgId, { source_id: source.id, name: 'Review requested → requested reviewers', on: 'github.pull_request.review_requested', filter: {}, as: 'review', title: null, body: null, to: { requested_reviewers: true }, else: null, enabled: true }, await userId(ann));
		const deliver = async (kind: string, id: string, cast: { author: string; reviewer: string }, s = secret) => {
			const sample = githubSample(kind, { repo: 'example/harbor', ...cast })!;
			const body = Buffer.from(JSON.stringify(sample.payload));
			return events.capture.take(source, [secret], { signature: githubSignature(s, body), eventId: id, event: sample.event }, body);
		};
		expect((await deliver('github.pull_request.review_requested', 'gh-0001', { author: ann.login, reviewer: bea.login }, 'not-the-secret')).outcome).toBe('bad_signature');
		const done = await deliver('github.pull_request.review_requested', 'gh-0002', { author: ann.login, reviewer: bea.login });
		expect(done.outcome).toBe('accepted');
		expect(done.routed).toMatchObject({ notified: 1, sent: [{ kind: 'review', to: ['Bea'] }] });
		const card = (await inbox(beaMac)).notifications.find((n) => n.source.type === 'source')!;
		expect(card).toMatchObject({ kind: 'review', title: `${ann.login} asks you to review example/harbor#41`, source: { source: { name: 'tidepool repo', preset: 'github' }, event: { id: 'gh-0002' } } });
		// The same delivery again is a replay, and notifies nobody twice.
		expect((await deliver('github.pull_request.review_requested', 'gh-0002', { author: ann.login, reviewer: bea.login })).outcome).toBe('replay');
		// Its receipt keeps the normalised event and where it went, never the body.
		const [receipt] = await events.store.receipts(source.id, null, 5);
		expect(receipt).toMatchObject({ outcome: 'replay' });
		const kept = (await events.store.receipts(source.id, null, 5)).find((r) => r.delivery === 'gh-0002' && r.outcome === 'accepted')!;
		expect(kept.event).toMatchObject({ kind: 'github.pull_request.review_requested', actor: { login: ann.login }, body: { requested: [bea.login] } });
		expect(Object.keys(kept.event!.body).sort()).toEqual(['pr', 'repo', 'requested']);
		// The PR merged on GitHub: its review card expires.
		await deliver('github.pull_request.closed', 'gh-0003', { author: ann.login, reviewer: bea.login });
		expect((await inbox(beaMac)).notifications.find((n) => n.id === card.id)!.state).toBe('expired');
		// A sample reaches nobody but whoever tests it, who asked for it, as a test.
		const before = (await inbox(beaMac)).seq;
		const sample = await events.capture.sendSample(orgId, source.id, 'github.pull_request.review_requested', { repo: 'example/harbor', author: ann.login, reviewer: bea.login }, await userId(ann));
		expect(sample).toMatchObject({ outcome: 'test', routed: { notified: 0, test: expect.any(String) }, plan: { sends: [{ recipients: [{ login: bea.login }] }] } });
		expect((await inbox(beaMac, before)).notifications).toEqual([]);
		expect((await inbox(annMac)).notifications.filter((n) => n.title.includes('asks you to review'))).toEqual([expect.objectContaining({ id: sample!.routed!.test, test: true })]);
	});
});
