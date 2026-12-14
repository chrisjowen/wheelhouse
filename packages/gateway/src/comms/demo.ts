// The demo's fleet comms (WHC_DEMO=1, a loopback preview only): Larkspur Market's crew room (with a post
// its owner hid), two PRs asked to be reviewed and one merged, a question answered and saved as knowledge
// and one still open, and what its ships did, as its people would have posted them over the last day. Each PR's topic is backed by its review request in
// the Payments squad, as one asked from Wheelhouse is, and the saved answer is a `faq` in the squad's Docket,
// as Save as knowledge files one. Every name, repository and PR is invented.
import type { Entitlements } from '../entitlements/service.js';
import type { Demo } from '../teams/demo.js';
import { checkFacts } from '../teams/facts.js';
import { ReviewStore } from '../teams/reviews.js';
import type { Teams } from '../teams/service.js';
import { KNOWLEDGE_WRITER, REVIEW_WRITER } from './comms.js';
import type { CommsStore, EventKind, TopicState } from './store.js';

const minute = 60_000;
const hour = 60 * minute;

/** One line of the demo's history: who, how long ago, and what. */
type Line = [login: string, ago: number, kind: EventKind, body?: Record<string, unknown>, opts?: { mate?: boolean; state?: TopicState }];

/** Fills in Larkspur's comms once; a fleet that has anything in its crew room is left as it is. */
export async function seedCommsDemo(comms: CommsStore, entitlements: Entitlements, demo: Demo, teams: Teams): Promise<void> {
	const fleet = demo.fleetId;
	// Beta has no fleet chat: the operator's say switches it on for Larkspur, as the team plan has it.
	await entitlements.setOverride(fleet, 'fleet_chat', { state: 'on', limits: {}, reason: 'The demo company talks as a fleet.', by: null });
	const room = await comms.crewRoom(fleet);
	if (room.last_cursor > 0) return;

	const id = (login: string) => demo.users.get(login)!.id;
	const now = comms.now();
	// The fleet's home team keeps its review requests (Fleets.homeTeam). A store of its own, so the history
	// below writes each topic's state change itself, at the time it happened.
	const home = (await comms.db.query<{ id: string; slug: string }>('select id, slug from teams where org_id = $1 order by created_at, id limit 1', [fleet]))[0]!;
	const reviews = new ReviewStore(comms.db, comms.now);
	const requests = new Map<() => string, { by: string; ago: number; pr: ReturnType<typeof pr>; merged?: number }>();
	// Each topic's lines, appended in the order they happened across every topic, so cursors follow time.
	const lines: { topic: () => string; line: Line }[] = [];
	const say = (topic: () => string, ...ls: Line[]) => ls.forEach((line) => lines.push({ topic, line }));
	const opened: { title: string; kind: 'review' | 'question'; by: string; ago: number; set: (id: string) => void; get: () => string }[] = [];
	const topic = (kind: 'review' | 'question', by: string, ago: number, title: string) => {
		let topicId = '';
		const get = () => topicId;
		opened.push({ title, kind, by, ago, set: (v) => (topicId = v), get });
		return get;
	};
	/** A review topic, backed by its PR's review request; `merged` how long ago it merged. */
	const review = (by: string, ago: number, p: ReturnType<typeof pr>, merged?: number) => {
		const t = topic('review', by, ago, p.title);
		requests.set(t, { by, ago, pr: p, merged });
		return t;
	};
	const crew = () => room.id;

	say(
		crew,
		['sofia-reyes', 26 * hour, 'member.joined'],
		['dev-kapoor', 22 * hour, 'post', { text: 'Morning all. The refunds-worker deploy goes out after lunch: shout if you’re mid-change in there.' }],
		['marcus-bell', 21.8 * hour, 'post', { text: 'Clear from me. I’m heads down on the ledger client until 3.' }],
		['sofia-reyes', 20 * hour, 'post', { text: 'Storefront has the new checkout banner behind `checkout.banner_v2`. The flag is off in prod.' }],
		['tom-okafor', 6.2 * hour, 'post', { text: 'Sorry, that connection string shouldn’t have gone in here. Rotated it.' }],
		['tom-okafor', 6 * hour, 'post', { text: 'Staging was slow for about ten minutes around 11:40: that was me resizing the cluster. Back to normal now.' }],
		['priya-nair', 5.8 * hour, 'post', { text: 'Thanks Tom, that explains the flaky checkout e2e run.' }],
		['dev-kapoor', 1.2 * hour, 'post', { text: 'Two PRs waiting for eyes in Review requests. Ask your first mate if you have a minute.' }]
	);

	const idempotency = pr('refunds-worker', 388, 'Idempotency keys on refund requests', 142, 18, 6);
	const merged = review('marcus-bell', 23 * hour, idempotency, 19 * hour);
	say(
		merged,
		['marcus-bell', 23 * hour, 'review.requested', idempotency],
		['dev-kapoor', 22.5 * hour, 'review.asked'],
		['dev-kapoor', 22.2 * hour, 'review.verdict', verdict('approve', 'Keys are checked before the processor call, so a retried refund settles once.', ['The 24-hour key window matches the processor’s own.', 'Nice test for the double-submit case.']), { mate: true }],
		['marcus-bell', 19 * hour, 'topic.state', { state: 'merged' }, { state: 'merged' }]
	);

	const retry = pr('payments-api', 414, 'Retry the ledger write when the processor times out', 84, 12, 5);
	const ledger = review('marcus-bell', 3 * hour, retry);
	say(
		ledger,
		['marcus-bell', 3 * hour, 'review.requested', retry],
		['priya-nair', 2.7 * hour, 'review.asked'],
		['priya-nair', 2.7 * hour - minute, 'post', { text: 'Asking my first mate to look: checkout calls this path.' }],
		[
			'priya-nair',
			2.4 * hour,
			'review.verdict',
			verdict('comments', 'Works, but the retry has no upper bound on its backoff.', ['Cap the backoff at 30 s so a stuck processor can’t hold the worker.', 'The retry log line would help on-call: include the payment id.']),
			{ mate: true }
		],
		['tom-okafor', 2.2 * hour, 'review.asked'],
		['tom-okafor', 2 * hour, 'review.verdict', verdict('approve', 'Safe to ship once the cap is in.', ['Metrics already count the retries, so alerts will see a stuck processor.']), { mate: true }],
		['marcus-bell', 1.5 * hour, 'post', { text: 'Pushed the cap and the payment id in the log line. Thanks both.' }]
	);

	const cms = pr('web-storefront', 231, 'Move the checkout banner copy into the CMS', 56, 31, 4);
	const banner = review('sofia-reyes', 40 * minute, cms);
	say(banner, ['sofia-reyes', 40 * minute, 'review.requested', cms]);

	const question = 'Why do refunds take two days to show on the ledger?';
	const answer = 'refunds-worker settles with the processor in its nightly batch, and the ledger only books what settled. So a refund shows the morning after it settles: up to two days at a weekend.';
	const fact = 'faq.refunds-settlement-timing';
	const refunds = topic('question', 'sofia-reyes', 9 * hour, question);
	say(
		refunds,
		['marcus-bell', 8.6 * hour, 'post', { text: answer, answer: true }],
		['sofia-reyes', 8.4 * hour, 'post', { text: 'That’s what customer support needed. Thanks Marcus.' }],
		['sofia-reyes', 8.3 * hour, 'knowledge.saved', { fact, title: question, team: home.slug, from: 'answer by Marcus Bell' }],
		['sofia-reyes', 8.3 * hour, 'topic.state', { state: 'answered' }, { state: 'answered' }]
	);

	// What their ships did today (docs/events.md, "Ships sending events"), in the fleet's ships topic.
	const shipsId = (await comms.shipsTopic(fleet)).id;
	const ships = () => shipsId;
	const on = (machine: string, task: { id: string; title: string; project: string }, more: Record<string, unknown> = {}) => ({ ship: { id: `demo-${machine}`, name: machine }, task, ...more });
	const retries = { id: 'ledger-client-retries', title: 'Retry the ledger client on 503s', project: 'refunds-worker' };
	const declines = { id: 'checkout-decline-codes', title: 'A message for each decline code', project: 'checkout-service' };
	const flagged = { id: 'storefront-banner-v2', title: 'Checkout banner behind a flag', project: 'web-storefront' };
	const dashboard = { id: 'refunds-dashboard', title: 'Refunds dashboard', project: 'refunds-worker' };
	const mate = { mate: true };
	say(
		ships,
		['sofia-reyes', 21 * hour, 'ship.task.dispatched', on('sofia-air', flagged), mate],
		['sofia-reyes', 20.5 * hour, 'ship.pr.raised', on('sofia-air', flagged, { pr: { url: 'https://git.larkspur.test/payments/web-storefront/pull/991', repo: 'larkspur/web-storefront', number: 991, title: 'Checkout banner v2 behind checkout.banner_v2' } }), mate],
		['sofia-reyes', 19.5 * hour, 'ship.pr.merged', on('sofia-air', flagged, { pr: { url: 'https://git.larkspur.test/payments/web-storefront/pull/991', repo: 'larkspur/web-storefront', number: 991 } }), mate],
		['marcus-bell', 3 * hour, 'ship.task.dispatched', on('marcus-mbp', retries), mate],
		['marcus-bell', 2.6 * hour, 'ship.task.step', on('marcus-mbp', retries, { step: 'Building', passage: ['Queued', 'Building', 'Validating', 'Pull request', 'Landed'] }), mate],
		['priya-nair', 2 * hour, 'ship.task.dispatched', on('priya-studio', declines), mate],
		['marcus-bell', 1.5 * hour, 'ship.pr.raised', on('marcus-mbp', retries, { pr: { url: 'https://git.larkspur.test/payments/refunds-worker/pull/391', repo: 'larkspur/refunds-worker', number: 391, title: 'Retry ledger calls on 503 with backoff' } }), mate],
		['marcus-bell', 1.4 * hour, 'ship.task.step', on('marcus-mbp', retries, { step: 'Pull request' }), mate],
		['priya-nair', 1 * hour, 'ship.task.step', on('priya-studio', declines, { step: 'Building' }), mate],
		['priya-nair', 40 * minute, 'ship.screenshot.added', on('priya-studio', declines, { item: { name: 'decline-messages.png', type: 'image/png', url: 'https://files.larkspur.test/checkout/decline-messages.png', local: false } }), mate],
		['dev-kapoor', 25 * minute, 'ship.task.dispatched', on('dev-desk', dashboard), mate],
		['dev-kapoor', 15 * minute, 'ship.preview.ready', on('dev-desk', dashboard, { item: { name: 'Refunds dashboard', type: 'text/html', url: 'http://127.0.0.1:5173/refunds', local: true } }), mate],
		['dev-kapoor', 10 * minute, 'ship.document.added', on('dev-desk', dashboard, { item: { name: 'refunds-dashboard-notes.md', type: 'text/markdown', url: 'https://files.larkspur.test/refunds/dashboard-notes.md', local: false } }), mate]
	);

	const sandbox = topic('question', 'priya-nair', 50 * minute, 'Is there a sandbox card that always declines?');
	say(sandbox, ['tom-okafor', 30 * minute, 'post', { text: 'I think the processor’s docs list one for each decline code. Not sure which we use in the e2e suite though.' }]);

	// Topics open when their first line happens; everything else follows in time order.
	const reviewOf = async (o: (typeof opened)[number]) => {
		const r = requests.get(o.get);
		if (!r) return undefined;
		const { add: _a, del: _d, files: _f, ...p } = r.pr;
		const made = await reviews.upsert(home.id, id(r.by), null, { writer: REVIEW_WRITER, ...p, summary: '', touches: [], checks: [], state: 'open' }, now - r.ago - 1);
		if (made === 'not_yours') throw new Error(`demo review ${p.repo}#${p.number}: not_yours`);
		if (r.merged) await reviews.setPrState(home.id, made.review.id, 'merged', now - r.merged);
		return made.review.id;
	};
	// A connection string pasted into the crew room, which Dev, the fleet's owner, hid.
	let pasted = 0;
	const hidden = [
		{
			ago: 6.3 * hour,
			run: async () =>
				void (pasted = (await comms.append(fleet, { topicId: room.id, kind: 'post', actor: id('tom-okafor'), body: { text: 'Staging ledger DB, for whoever needs it: postgres://ledger:(the staging password)@db.staging.larkspur.test/ledger' }, at: now - 6.3 * hour }))!.event.cursor)
		},
		{ ago: 6.25 * hour, run: async () => void (await comms.hide(fleet, pasted, id('dev-kapoor'), now - 6.25 * hour)) }
	];
	const steps = [
		...hidden,
		...opened.map((o) => ({ ago: o.ago + 1, run: async () => o.set((await comms.open(fleet, { kind: o.kind, title: o.title, by: id(o.by), reviewId: await reviewOf(o), at: now - o.ago - 1 })).topic.id) })),
		...lines.map(({ topic, line: [login, ago, kind, body, opts] }) => ({
			ago,
			run: async () => void (await comms.append(fleet, { topicId: topic(), kind, actor: id(login), mate: opts?.mate, body, state: opts?.state, at: now - ago }))
		}))
	].sort((a, b) => b.ago - a.ago);
	for (const step of steps) await step.run();

	// The saved answer, in the squad's Docket as Save as knowledge files it.
	const squad = await teams.store.get(home.id);
	if (squad?.docket_state === 'ready') {
		const checked = checkFacts([{ id: fact, type: 'faq', title: question, body: answer, evidence: [{ source: 'person', sourceRef: `Larkspur Market fleet comms: ${question}`, note: 'Answered by @marcus-bell in Larkspur Market’s fleet comms.' }] }]);
		if ('problems' in checked) throw new Error(`demo knowledge refused: ${JSON.stringify(checked.problems)}`);
		const filed = await teams.file(squad, 'sofia-reyes', KNOWLEDGE_WRITER, checked.facts);
		if (filed.refused || filed.failed) throw new Error(`demo knowledge ${fact}: ${(filed.refused ?? filed.failed)!.message}`);
	}

	// Everyone read up to an hour and a half ago, so only what came since shows unread.
	const read = new Map<string, number>();
	for (const e of await comms.since(fleet, 0, 1000)) if (e.at <= now - 1.5 * hour) read.set(e.topic_id, e.cursor);
	for (const login of ['dev-kapoor', 'tom-okafor', 'priya-nair', 'marcus-bell', 'sofia-reyes']) {
		for (const [topicId, cursor] of read) await comms.markRead(fleet, id(login), topicId, cursor);
	}
}

function pr(repo: string, number: number, title: string, add: number, del: number, files: number) {
	return { url: `https://git.larkspur.test/payments/${repo}/pull/${number}`, repo: `larkspur/${repo}`, number, title, add, del, files };
}

function verdict(v: 'approve' | 'comments' | 'changes', summary: string, notes: string[]) {
	return { verdict: v, summary, notes };
}
