import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FleetsResult } from '../../fleets';
import {
	KIND_TTL_DAYS,
	NOTIFY_VIEW_SCHEMA,
	parseNotification,
	parseNotifyPage,
	RINGS,
	type FleetNotification,
	type NotificationsView,
	type NotifyKind,
	type NotifyState,
	type OutgoingNotification,
	type PendingSend
} from '../../notifications';

/**
 * The captain's fleet notifications (wheelhouse-cloud docs/notifications.md, "Fleetyard",
 * "Delivery"), read through this Mac's pairing and kept here for the chat's Fleet thread.
 *
 * - **Read.** `sync` asks each fleet the ship is in for what changed after the highest
 *   `seq` it kept (`GET …/notifications?after=`), page by page, and keeps each one as
 *   Fleetyard last said it. Pages hear the whole view on `/api/events` (`notifications`)
 *   whenever it changes. While a page is open it asks again every half minute; Fleetyard's
 *   live `notify` feature on the connector's socket can replace that without changing what
 *   the pages hear.
 * - **Changed.** Dismiss, Undo, Hand to Firstmate and Clear are the person's own state,
 *   sent at once (`POST …/<id>/state`, `…/clear`) and shown before Fleetyard answers; a
 *   refusal puts the card back as it was. A state Fleetyard could not be reached for is
 *   kept here (`pending`) and sent again on each sync until it answers, and a sync never
 *   reopens it meanwhile: a dismissed card stays dismissed.
 * - **Sent.** Tell the fleet, `/notify` and the captain's rules send through `send`.
 *
 * Kept in `<config>/cloud/notifications.json`: every open one, and the rest for three days.
 *
 * `PreviewHub` stands in for Fleetyard's notifications in a preview
 * (`WHEELHOUSE_PREVIEW_NOTIFICATIONS=<file>`): the same requests, answered from that file,
 * seeded with a fleet's worth of samples, so the Fleet thread can be tried before (or
 * without) a gateway that has them.
 */

export const NOTIFY_CACHE_SCHEMA = 'wheelhouse-notifications-cache.v1';

/** Changed ones kept after they stop being open. */
const KEEP_HANDLED_MS = 3 * 24 * 60 * 60_000;
/** Kept per fleet, at most: the oldest handled ones go first. */
const MAX_KEPT = 500;
/** Pages asked for in one sync, at most. */
const MAX_PAGES = 10;
/** How often an open page's view is asked for again. */
const POLL_MS = 30_000;

type Call = <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<FleetsResult<T>>;

export interface FleetNotifyDeps {
	call: Call;
	/** The fleets this ship is in, or why they can't be read. */
	fleets: () => Promise<
		{ ok: true; fleets: { slug: string; name: string }[] } | { ok: false; why: string }
	>;
	/** The captain's sends waiting on "ask me first" (notify-rules.ts). */
	asks?: () => Promise<PendingSend[]>;
	/** Rings the ship's bell for a new one that asks something of the captain. */
	ring?: (n: FleetNotification) => void;
	/** Whether this is the preview's stand-in. */
	preview?: boolean;
	now?: () => number;
}

/** A state the person set that Fleetyard has not heard yet, by `<fleet>/<id>`. */
interface PendingState {
	fleet: string;
	id: string;
	state: Exclude<NotifyState, 'expired'>;
	stateAt: number;
	task: { id: string; title: string } | null;
}

interface Kept {
	schema: typeof NOTIFY_CACHE_SCHEMA;
	fleets: Record<string, { seq: number; items: FleetNotification[] }>;
	pending: Record<string, PendingState>;
}

const empty = (): Kept => ({ schema: NOTIFY_CACHE_SCHEMA, fleets: {}, pending: {} });
const STATES = ['open', 'dismissed', 'handed_to_firstmate'] as const;
/** Fleetyard did not answer (status 0) or failed (5xx): not a refusal of the change itself. */
const unreachable = (status: number) => status === 0 || status >= 500;
const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const ID = /^[A-Za-z0-9_:-]{4,80}$/;

export function parseKept(v: unknown): Kept {
	if (!isObj(v) || v.schema !== NOTIFY_CACHE_SCHEMA || !isObj(v.fleets)) return empty();
	const out = empty();
	for (const [slug, f] of Object.entries(v.fleets)) {
		if (!SLUG.test(slug) || !isObj(f) || !Array.isArray(f.items)) continue;
		out.fleets[slug] = {
			seq: typeof f.seq === 'number' && Number.isSafeInteger(f.seq) ? f.seq : 0,
			items: f.items
				.map((n) => parseNotification(n, slug))
				.filter((n): n is FleetNotification => !!n)
		};
	}
	for (const [key, p] of Object.entries(isObj(v.pending) ? v.pending : {})) {
		if (!isObj(p) || typeof p.fleet !== 'string' || typeof p.id !== 'string') continue;
		if (!SLUG.test(p.fleet) || !ID.test(p.id) || key !== `${p.fleet}/${p.id}`) continue;
		const state = STATES.find((s) => s === p.state);
		if (!state) continue;
		const t = isObj(p.task) ? p.task : null;
		out.pending[key] = {
			fleet: p.fleet,
			id: p.id,
			state,
			stateAt: typeof p.stateAt === 'number' ? p.stateAt : 0,
			task:
				t && typeof t.id === 'string' && typeof t.title === 'string'
					? { id: t.id, title: t.title }
					: null
		};
	}
	return out;
}

export type NotifyResult<T> =
	{ ok: true; value: T } | { ok: false; status: number; message: string };

export class FleetNotify {
	private kept: Kept | null = null;
	private writing: Promise<void> = Promise.resolve();
	private listeners = new Set<(v: NotificationsView) => void>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private syncing: Promise<void> | null = null;
	private problem: string | null = null;
	private fleetNames = new Map<string, string>();
	private now: () => number;

	constructor(
		private file: string,
		private deps: FleetNotifyDeps
	) {
		this.now = deps.now ?? Date.now;
	}

	get preview(): boolean {
		return this.deps.preview === true;
	}

	private async load(): Promise<Kept> {
		if (this.kept) return this.kept;
		let v: unknown = null;
		try {
			v = JSON.parse(await readFile(this.file, 'utf8'));
		} catch {
			// none yet, or unreadable: start again
		}
		this.kept = parseKept(v);
		return this.kept;
	}

	private save(): Promise<void> {
		const text = JSON.stringify(this.kept ?? empty()) + '\n';
		this.writing = this.writing
			.catch(() => {})
			.then(async () => {
				await mkdir(path.dirname(this.file), { recursive: true });
				const tmp = `${this.file}.${process.pid}.tmp`;
				await writeFile(tmp, text, { mode: 0o600 });
				await rename(tmp, this.file);
			});
		return this.writing;
	}

	/** What the pages read: every fleet's, oldest first. */
	async view(): Promise<NotificationsView> {
		const kept = await this.load();
		const notifications = Object.values(kept.fleets)
			.flatMap((f) => f.items)
			.sort((a, b) => a.at - b.at);
		return {
			schema: NOTIFY_VIEW_SCHEMA,
			on: true,
			problem: this.problem,
			fleets: [...this.fleetNames].map(([slug, name]) => ({ slug, name })),
			notifications,
			asks: (await this.deps.asks?.().catch(() => [])) ?? [],
			...(this.preview ? { preview: true } : {})
		};
	}

	/** Pages hear the view whenever it changes; while any listens, Fleetyard is asked every half minute. */
	subscribe(fn: (v: NotificationsView) => void): () => void {
		this.listeners.add(fn);
		if (!this.timer) {
			this.timer = setInterval(() => void this.sync().catch(() => {}), POLL_MS);
			this.timer.unref?.();
		}
		void this.sync().catch(() => {});
		return () => {
			this.listeners.delete(fn);
			if (!this.listeners.size && this.timer) {
				clearInterval(this.timer);
				this.timer = null;
			}
		};
	}

	/** Tell every page what is there now. */
	async changed(): Promise<void> {
		if (!this.listeners.size) return;
		const v = await this.view();
		for (const fn of this.listeners) fn(v);
	}

	/** Ask each fleet what changed since the last look. One at a time; a second caller waits for it. */
	sync(): Promise<void> {
		if (!this.syncing)
			this.syncing = this.syncOnce().finally(() => {
				this.syncing = null;
			});
		return this.syncing;
	}

	private async syncOnce(): Promise<void> {
		const fleets = await this.deps.fleets().catch((e) => ({ ok: false as const, why: String(e) }));
		if (!fleets.ok) {
			if (this.problem !== fleets.why) {
				this.problem = fleets.why;
				await this.changed();
			}
			return;
		}
		this.fleetNames = new Map(fleets.fleets.map((f) => [f.slug, f.name]));
		const kept = await this.load();
		let changed = false;
		let problem: string | null = null;
		for (const { slug } of fleets.fleets) {
			const rang = !!kept.fleets[slug]?.seq;
			const mine = (kept.fleets[slug] ??= { seq: 0, items: [] });
			for (let page = 0; page < MAX_PAGES; page++) {
				const q = mine.seq ? `?after=${mine.seq}` : '';
				const got = await this.deps.call<unknown>(
					'GET',
					`/v1/fleets/${encodeURIComponent(slug)}/notifications${q}`
				);
				if (!got.ok) {
					// A gateway without notifications yet says 404: there is nothing to read, not a fault.
					if (got.status !== 404) problem = got.message;
					break;
				}
				const read = parseNotifyPage(got.value, slug);
				if (!read) {
					problem = 'Fleetyard’s notifications are not in a shape this Wheelhouse reads.';
					break;
				}
				for (const n of read.list) {
					// Fleetyard has not heard what the person set yet: theirs wins meanwhile.
					const p = kept.pending[`${slug}/${n.id}`];
					if (p) Object.assign(n, { state: p.state, stateAt: p.stateAt, task: p.task ?? n.task });
					const i = mine.items.findIndex((x) => x.id === n.id);
					if (i >= 0) mine.items[i] = n;
					else {
						mine.items.push(n);
						// What was there before this Wheelhouse first looked is not news.
						if (rang && n.state === 'open' && RINGS.includes(n.kind)) this.deps.ring?.(n);
					}
					changed = true;
				}
				if (read.seq > mine.seq) mine.seq = read.seq;
				if (!read.more) break;
			}
			changed = this.trim(mine) || changed;
		}
		changed = (await this.resend(kept)) || changed;
		for (const slug of Object.keys(kept.fleets))
			if (!this.fleetNames.has(slug)) {
				delete kept.fleets[slug];
				changed = true;
			}
		if (problem !== this.problem) {
			this.problem = problem;
			changed = true;
		}
		if (changed) {
			await this.save();
			await this.changed();
		}
	}

	/** Drops what stopped being open three days ago, then the oldest handled past the most kept. */
	private trim(f: { items: FleetNotification[] }): boolean {
		const before = f.items.length;
		const cutoff = this.now() - KEEP_HANDLED_MS;
		f.items = f.items.filter((n) => n.state === 'open' || n.stateAt >= cutoff);
		if (f.items.length > MAX_KEPT) {
			const done = f.items
				.filter((n) => n.state !== 'open')
				.sort((a, b) => a.stateAt - b.stateAt)
				.slice(0, f.items.length - MAX_KEPT);
			f.items = f.items.filter((n) => !done.includes(n));
		}
		return f.items.length !== before;
	}

	private async find(fleet: string, id: string): Promise<FleetNotification | null> {
		return (await this.load()).fleets[fleet]?.items.find((n) => n.id === id) ?? null;
	}

	/** The person's own copy changed: shown at once, sent to Fleetyard, put back if it refuses. */
	async setState(
		fleet: string,
		id: string,
		state: Exclude<NotifyState, 'expired'>,
		task: { id: string; title: string } | null = null
	): Promise<NotifyResult<FleetNotification>> {
		if (!SLUG.test(fleet) || !ID.test(id))
			return { ok: false, status: 400, message: 'Name a notification of one of your fleets.' };
		const n = await this.find(fleet, id);
		if (!n) return { ok: false, status: 404, message: 'There is no such notification.' };
		const before = { ...n };
		Object.assign(n, {
			state,
			stateAt: this.now(),
			task: state === 'handed_to_firstmate' ? (task ?? n.task) : n.task
		});
		await this.changed();
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(fleet)}/notifications/${encodeURIComponent(id)}/state`,
			{ state, ...(task ? { task } : {}) }
		);
		const kept = await this.load();
		const key = `${fleet}/${id}`;
		if (!got.ok && unreachable(got.status)) {
			// Kept here and sent again on the next sync: the card stays as the person left it.
			kept.pending[key] = { fleet, id, state, stateAt: n.stateAt, task: n.task ?? null };
			await this.save();
			await this.changed();
			return { ok: true, value: n };
		}
		delete kept.pending[key];
		if (!got.ok) {
			Object.assign(n, before);
			if (got.status === 409) n.state = 'expired';
			await this.save();
			await this.changed();
			return { ok: false, status: got.status, message: got.message };
		}
		const back = isObj(got.value) ? parseNotification(got.value.notification, fleet) : null;
		if (back) Object.assign(n, back);
		await this.save();
		await this.changed();
		return { ok: true, value: n };
	}

	/** Sends again each state Fleetyard could not be reached for; true when any settled. */
	private async resend(kept: Kept): Promise<boolean> {
		let settled = false;
		for (const [key, p] of Object.entries(kept.pending)) {
			if (!this.fleetNames.has(p.fleet)) continue;
			const got = await this.deps.call<unknown>(
				'POST',
				`/v1/fleets/${encodeURIComponent(p.fleet)}/notifications/${encodeURIComponent(p.id)}/state`,
				{ state: p.state, ...(p.task ? { task: p.task } : {}) }
			);
			if (!got.ok && unreachable(got.status)) continue;
			delete kept.pending[key];
			settled = true;
			const n = kept.fleets[p.fleet]?.items.find((x) => x.id === p.id);
			if (!n) continue;
			// Refused after all: dropped; a 409 means it expired meanwhile.
			if (!got.ok) n.state = got.status === 409 ? 'expired' : n.state;
			else {
				const back = isObj(got.value) ? parseNotification(got.value.notification, p.fleet) : null;
				if (back) Object.assign(n, back);
			}
		}
		return settled;
	}

	/** Clear: the person's open notifications in a fleet, up to the highest seq the thread showed. */
	async clear(fleet: string, upTo: number): Promise<NotifyResult<{ cleared: number }>> {
		if (!SLUG.test(fleet) || !Number.isSafeInteger(upTo))
			return { ok: false, status: 400, message: 'Name one of your fleets and how far to clear.' };
		const mine = (await this.load()).fleets[fleet];
		const open = (mine?.items ?? []).filter((n) => n.state === 'open' && n.seq <= upTo);
		const at = this.now();
		for (const n of open) Object.assign(n, { state: 'dismissed', stateAt: at });
		await this.changed();
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(fleet)}/notifications/clear`,
			{ upTo }
		);
		if (!got.ok) {
			for (const n of open) Object.assign(n, { state: 'open' });
			await this.changed();
			return { ok: false, status: got.status || 502, message: got.message };
		}
		await this.save();
		void this.sync().catch(() => {});
		return { ok: true, value: { cleared: open.length } };
	}

	/** One notification sent from this Wheelhouse (`POST …/notifications`). */
	async send(
		fleet: string,
		out: OutgoingNotification
	): Promise<NotifyResult<{ id: string | null; recipients: number | null; replay: boolean }>> {
		if (!SLUG.test(fleet)) return { ok: false, status: 400, message: 'Name one of your fleets.' };
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(fleet)}/notifications`,
			out
		);
		if (!got.ok) return { ok: false, status: got.status || 502, message: got.message };
		const v = isObj(got.value) ? got.value : {};
		const n =
			isObj(v.notification) && typeof v.notification.id === 'string' ? v.notification.id : null;
		const recipients =
			typeof v.recipients === 'number'
				? v.recipients
				: Array.isArray(v.recipients)
					? v.recipients.length
					: null;
		// What it sent may have reached the captain too (a note to themselves, a sample).
		void this.sync().catch(() => {});
		return { ok: true, value: { id: n, recipients, replay: v.replay === true } };
	}

	/** Sent lately, as Fleetyard has it: for each, how many handed it to their Firstmate. */
	async sent(fleet: string): Promise<NotifyResult<unknown>> {
		if (!SLUG.test(fleet)) return { ok: false, status: 400, message: 'Name one of your fleets.' };
		const got = await this.deps.call<unknown>(
			'GET',
			`/v1/fleets/${encodeURIComponent(fleet)}/notifications/sent`
		);
		return got.ok ? got : { ok: false, status: got.status || 502, message: got.message };
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.listeners.clear();
	}
}

/* ----------------------------------------------------- the preview's hub */

type HubPerson = { id: string; name: string; login: string; ship: string };
type HubNotification = Omit<FleetNotification, 'fleet'> & { fleet: string; for: string[] };

interface HubFile {
	schema: 'wheelhouse-preview-notifications.v1';
	me: HubPerson;
	fleet: { slug: string; name: string };
	people: HubPerson[];
	seq: number;
	notifications: HubNotification[];
	sent: (OutgoingNotification & { id: string; at: number; recipients: number; handed: number })[];
}

const DAY = 24 * 60 * 60_000;

const PEOPLE: HubPerson[] = [
	{ id: 'u-maya', name: 'Maya Chen', login: 'maya', ship: 'maya-mbp' },
	{ id: 'u-tom', name: 'Tom Reyes', login: 'tom', ship: 'tom-studio' },
	{ id: 'u-jonas', name: 'Jonas Berg', login: 'jonas', ship: 'jonas-air' },
	{ id: 'u-priya', name: 'Priya Nair', login: 'priya', ship: 'priya-mbp' },
	{ id: 'u-sam', name: 'Sam Rivera', login: 'sam', ship: 'sam-linux' },
	{ id: 'u-lena', name: 'Lena Ward', login: 'lena', ship: 'lena-mbp' }
];

const GITHUB = { id: 'src_tp41', name: 'tidepool repo', preset: 'github' };

/** One sample notification for the preview: what each kind looks like from each kind of sender. */
export function sampleNotification(
	kind: string,
	at: number,
	n: number
): Omit<HubNotification, 'fleet' | 'for' | 'seq'> {
	const p = (login: string) => PEOPLE.find((x) => x.login === login)!;
	const ship = (
		who: HubPerson,
		via: 'rule' | 'manual' | 'slash' | 'passage' | 'default',
		rule?: string
	) => ({
		type: (via === 'manual' || via === 'slash' ? 'member' : 'ship') as 'ship' | 'member',
		member: { id: who.id, name: who.name, login: who.login },
		ship: { id: `m-${who.login}`, name: who.ship },
		source: null,
		event:
			via === 'manual' || via === 'slash'
				? null
				: { id: `fm-${at}-${n}`, kind: 'ship.pr.raised', cursor: 4100 + n },
		via,
		rule: rule ? { id: `r_${n}`, name: rule } : null
	});
	const base = {
		id: `ntf_preview${String(n).padStart(4, '0')}`,
		at,
		stateAt: at,
		state: 'open' as const,
		task: null,
		alsoFrom: [],
		to: { fleet: true }
	};
	const ttl = (k: NotifyKind) => (KIND_TTL_DAYS[k] ? at + KIND_TTL_DAYS[k]! * DAY : null);
	const pr = (repo: string, num: number, title: string) => ({
		url: `https://github.com/example/${repo}/pull/${num}`,
		repo: `example/${repo}`,
		number: num,
		title
	});
	switch (kind) {
		case 'review': {
			const r = pr('cloud', 212, 'feat: shared fleet search');
			return {
				...base,
				kind: 'review',
				title: 'Review: shared fleet search',
				body: 'Adds one search box over every member’s docs. About 340 lines; the index is the part worth a look.',
				source: ship(p('maya'), 'rule', 'PRs on cloud → fleet review'),
				about: {
					task: { id: 'cl-fleet-search', title: 'Shared fleet search', project: 'cloud' },
					pr: r
				},
				actions: [
					{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' },
					{ kind: 'open', label: 'Open PR', href: r.url },
					{ kind: 'reply', label: 'Reply to Maya' }
				],
				expiresAt: ttl('review')
			};
		}
		case 'review-github': {
			const r = pr('tidepool', 41, 'feat: shareable album links');
			return {
				...base,
				kind: 'review',
				title: 'tom asks you to review example/tidepool#41',
				body: 'feat: shareable album links',
				source: {
					type: 'source',
					member: null,
					ship: null,
					source: GITHUB,
					event: { id: `gh-${at}`, kind: 'github.pull_request.review_requested', cursor: null },
					via: 'rule',
					rule: { id: 'sr_9q2m', name: 'Review requested → requested reviewers' }
				},
				about: { pr: r },
				to: { requested_reviewers: true },
				actions: [
					{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' },
					{ kind: 'open', label: 'Open PR', href: r.url }
				],
				expiresAt: ttl('review')
			};
		}
		case 'verdict': {
			const r = pr('lumen', 88, 'feat: export an album as a zip');
			return {
				...base,
				kind: 'verdict',
				title: 'Changes requested on Export an album as a zip',
				body: 'Jonas’s first mate: the zip is built in memory; stream it instead, or a 2 GB album takes the server down.',
				source: {
					...ship(p('jonas'), 'rule'),
					event: { id: `rv-${at}`, kind: 'review.verdict', cursor: 4120 + n },
					rule: null
				},
				about: {
					task: { id: 'lm-zip-export', title: 'Export an album as a zip', project: 'lumen' },
					pr: r
				},
				actions: [
					{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' },
					{ kind: 'open', label: 'Open PR', href: r.url }
				],
				expiresAt: ttl('verdict')
			};
		}
		case 'question':
			return {
				...base,
				kind: 'question',
				title: 'Is the export API stable enough to build on?',
				body: 'I’d like to call it from the mobile app this week. Any breaking changes planned?',
				source: ship(p('priya'), 'slash'),
				about: {},
				actions: [
					{ kind: 'reply', label: 'Reply to Priya' },
					{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' }
				],
				expiresAt: ttl('question')
			};
		case 'waiting':
			return {
				...base,
				kind: 'waiting',
				title: 'Blocked: socket per photo in the uploader',
				body: 'Sam’s task is waiting on lumen opening one socket per photo; it needs your call on pooling.',
				source: ship(p('sam'), 'rule', 'Blocked → tell them'),
				about: { task: { id: 'up-pool', title: 'Pooled uploads', project: 'uploader' } },
				actions: [
					{ kind: 'reply', label: 'Reply to Sam' },
					{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' }
				],
				expiresAt: ttl('waiting')
			};
		case 'alert': {
			const href = 'https://github.com/example/tidepool/actions/runs/9182736450';
			return {
				...base,
				kind: 'alert',
				title: 'CI failed on share-links',
				body: 'example/tidepool#41',
				source: {
					type: 'source',
					member: null,
					ship: null,
					source: GITHUB,
					event: { id: `gh-run-${at}`, kind: 'github.workflow_run.completed', cursor: null },
					via: 'rule',
					rule: { id: 'sr_c4f1', name: 'CI failed → whoever pushed' }
				},
				about: { pr: pr('tidepool', 41, 'feat: shareable album links') },
				to: { actor: true },
				actions: [
					{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' },
					{ kind: 'open', label: 'Open run', href }
				],
				expiresAt: ttl('alert')
			};
		}
		case 'release':
			return {
				...base,
				kind: 'fyi',
				title: 'Tidepool 2.4 (v2.4.0) released by lena-ward',
				body: '',
				source: {
					type: 'source',
					member: null,
					ship: null,
					source: GITHUB,
					event: { id: `gh-rel-${at}`, kind: 'github.release.published', cursor: null },
					via: 'rule',
					rule: { id: 'sr_r1', name: 'Releases → the fleet' }
				},
				about: {},
				actions: [
					{
						kind: 'open',
						label: 'Open release',
						href: 'https://github.com/example/tidepool/releases/tag/v2.4.0'
					}
				],
				expiresAt: ttl('fyi')
			};
		case 'preview':
			return {
				...base,
				kind: 'fyi',
				title: 'Preview ready: Status page redesign',
				body: 'tidepool-web',
				source: ship(p('tom'), 'passage', 'Passage: Preview'),
				about: {
					task: { id: 'tp-status', title: 'Status page redesign', project: 'tidepool-web' }
				},
				actions: [
					{ kind: 'open', label: 'Open preview', href: 'https://example.com/preview/status' }
				],
				expiresAt: ttl('fyi')
			};
		case 'note':
		default:
			return {
				...base,
				kind: 'note',
				title: 'Heads up: the staging database restarts at 6pm',
				body: 'Ten minutes or so. Anything long-running against it, pause it first.',
				source: ship(p('maya'), 'manual'),
				about: {},
				actions: [{ kind: 'reply', label: 'Reply to Maya' }],
				expiresAt: ttl('note')
			};
	}
}

/** The sample kinds the preview's Send a sample offers, in its menu's words. */
export const SAMPLE_KINDS: { kind: string; name: string }[] = [
	{ kind: 'review', name: 'Maya asks for your review' },
	{ kind: 'review-github', name: 'GitHub: review requested' },
	{ kind: 'verdict', name: 'Jonas’s first mate: changes requested' },
	{ kind: 'question', name: 'Priya asks a question' },
	{ kind: 'waiting', name: 'Sam is blocked on you' },
	{ kind: 'alert', name: 'GitHub: CI failed' },
	{ kind: 'release', name: 'GitHub: a release' },
	{ kind: 'preview', name: 'Tom’s preview is ready' },
	{ kind: 'note', name: 'Maya sends a note' }
];

function seedHub(now: number, fleet: { slug: string; name: string }): HubFile {
	const me: HubPerson = { id: 'u-me', name: 'You', login: 'captain', ship: 'this-mac' };
	const kinds = [
		'note',
		'release',
		'question',
		'alert',
		'waiting',
		'review-github',
		'verdict',
		'review'
	];
	const notifications = kinds.map((k, i) => ({
		...sampleNotification(k, now - (kinds.length - i) * 37 * 60_000, i + 1),
		fleet: fleet.slug,
		for: [me.login],
		seq: i + 1
	}));
	return {
		schema: 'wheelhouse-preview-notifications.v1',
		me,
		fleet,
		people: PEOPLE,
		seq: kinds.length,
		notifications,
		sent: []
	};
}

/**
 * Fleetyard's notifications, stood in for by a file (see the top). Answers exactly the
 * requests `FleetNotify` makes, as Fleetyard would, for one fleet and one person.
 */
export class PreviewHub {
	private writing: Promise<void> = Promise.resolve();
	private n = 100;

	constructor(
		private file: string,
		private now: () => number = Date.now,
		private fleet = { slug: 'preview-fleet', name: 'Preview fleet' }
	) {}

	private async read(): Promise<HubFile> {
		try {
			const v = JSON.parse(await readFile(this.file, 'utf8')) as HubFile;
			if (v?.schema === 'wheelhouse-preview-notifications.v1') return v;
		} catch {
			// none yet: seed it
		}
		const seeded = seedHub(this.now(), this.fleet);
		await this.write(seeded);
		return seeded;
	}

	private write(h: HubFile): Promise<void> {
		this.writing = this.writing
			.catch(() => {})
			.then(async () => {
				await mkdir(path.dirname(this.file), { recursive: true });
				const tmp = `${this.file}.${process.pid}.tmp`;
				await writeFile(tmp, JSON.stringify(h, null, '\t') + '\n');
				await rename(tmp, this.file);
			});
		return this.writing;
	}

	async fleets(): Promise<{ ok: true; fleets: { slug: string; name: string }[] }> {
		return { ok: true, fleets: [(await this.read()).fleet] };
	}

	/** A sample arrives for the captain, as a member's ship or a source would send it. */
	async sample(kind: string): Promise<string> {
		const h = await this.read();
		const at = this.now();
		const s = sampleNotification(kind, at, ++this.n + (Math.floor(at / 1000) % 100_000));
		h.seq++;
		h.notifications.push({
			...s,
			id: `ntf_s${at.toString(36)}`,
			fleet: h.fleet.slug,
			for: [h.me.login],
			seq: h.seq
		});
		await this.write(h);
		return s.title;
	}

	call: Call = async <T>(method: 'GET' | 'POST', p: string, body?: unknown) => {
		const ok = (value: unknown) => ({ ok: true as const, value: value as T });
		const no = (status: number, message: string) => ({
			ok: false as const,
			status,
			code: null,
			message,
			manage: null
		});
		const m =
			/^\/v1\/fleets\/([^/?]+)\/notifications(\/sent|\/clear|\/([^/]+)\/state)?(?:\?after=(\d+))?$/.exec(
				p
			);
		if (!m) return no(404, 'Not found');
		const h = await this.read();
		if (decodeURIComponent(m[1]) !== h.fleet.slug)
			return no(404, 'There is no such fleet, or you are not in it.');
		const mine = h.notifications.filter((n) => n.for.includes(h.me.login));
		const now = this.now();
		for (const n of mine)
			if (n.state === 'open' && n.expiresAt !== null && n.expiresAt <= now)
				Object.assign(n, { state: 'expired', stateAt: now, seq: ++h.seq });
		const strip = ({ for: _for, fleet: _fleet, ...n }: HubNotification) => n;
		if (method === 'GET' && !m[2]) {
			const after = m[4] ? Number(m[4]) : null;
			const list =
				after === null
					? mine.filter((n) => n.state === 'open' || n.stateAt > now - 3 * DAY)
					: mine.filter((n) => n.seq > after);
			return ok({
				schema: 'fleetyard-notifications.v1',
				notifications: list.sort((a, b) => a.seq - b.seq).map(strip),
				seq: h.seq,
				more: false
			});
		}
		if (method === 'GET' && m[2] === '/sent') return ok({ sent: h.sent.slice(-30).reverse() });
		const b = (body ?? {}) as Record<string, unknown>;
		if (method === 'POST' && m[2] === '/clear') {
			const upTo = Number(b.upTo);
			let cleared = 0;
			for (const n of mine)
				if (n.state === 'open' && n.seq <= upTo) {
					Object.assign(n, { state: 'dismissed', stateAt: now, seq: ++h.seq });
					cleared++;
				}
			await this.write(h);
			return ok({ cleared });
		}
		if (method === 'POST' && m[3]) {
			const n = mine.find((x) => x.id === decodeURIComponent(m[3]));
			if (!n) return no(404, 'There is no such notification.');
			if (n.state === 'expired') return no(409, 'It expired.');
			const state = b.state as NotifyState;
			if (!['open', 'dismissed', 'handed_to_firstmate'].includes(state))
				return no(400, 'Choose a state.');
			Object.assign(n, { state, stateAt: now, seq: ++h.seq });
			if (isObj(b.task)) n.task = b.task as { id: string; title: string };
			await this.write(h);
			return ok({ notification: strip(n) });
		}
		if (method === 'POST' && !m[2]) {
			const out = b as unknown as OutgoingNotification;
			const prior = h.sent.find((s) => s.clientId === out.clientId);
			if (prior)
				return ok({ notification: { id: prior.id }, recipients: prior.recipients, replay: true });
			const to = out.to as Record<string, unknown>;
			const people = Array.isArray(to.people) ? (to.people as string[]) : null;
			const unknown =
				people?.filter((l) => l !== h.me.login && !h.people.some((x) => x.login === l)) ?? [];
			if (unknown.length) return no(422, `Not in the fleet: ${unknown.join(', ')}.`);
			const recipients = people ? people.length : h.people.length;
			const id = `ntf_out${now.toString(36)}`;
			h.sent.push({ ...out, id, at: now, recipients, handed: 0 });
			// A note to themselves reaches them, as it would on Fleetyard.
			if (people?.includes(h.me.login)) {
				h.seq++;
				h.notifications.push({
					id: `${id}me`,
					fleet: h.fleet.slug,
					for: [h.me.login],
					seq: h.seq,
					kind: out.kind,
					title: out.title,
					body: out.body ?? '',
					source: {
						type: out.source.via === 'manual' || out.source.via === 'slash' ? 'member' : 'ship',
						member: { id: h.me.id, name: h.me.name, login: h.me.login },
						ship: { id: 'm-me', name: h.me.ship },
						source: null,
						event: out.source.event ? { ...out.source.event, cursor: null } : null,
						via: out.source.via,
						rule: out.source.rule ?? null
					},
					about: out.about ?? {},
					alsoFrom: [],
					to: out.to,
					actions: out.actions ?? [],
					at: now,
					expiresAt: KIND_TTL_DAYS[out.kind] ? now + KIND_TTL_DAYS[out.kind]! * DAY : null,
					state: 'open',
					stateAt: now,
					task: null
				});
			}
			await this.write(h);
			return ok({ notification: { id }, recipients, replay: false });
		}
		return no(404, 'Not found');
	};
}
