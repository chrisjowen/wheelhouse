import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FleetsResult } from '../../fleets';
import {
	parseShare,
	shares,
	type OutgoingShipEvent,
	type ShareSettings,
	type ShareView,
	type ShipEventKind
} from '../../shipevents';
import type { FleetView, TaskSummary as Task } from '../../types';
import { githubPull } from '../firstmate/evidence';

/**
 * This ship's work, told to its fleets (wheelhouse-cloud docs/events.md, "Ships sending
 * events"; `POST /v1/fleets/<slug>/comms/ships`, §6.14).
 *
 * - **Seen.** `ShipEventWatch` looks at each fleet view the collector builds, as the ship's
 *   bell does, and says what is new since the last: a task dispatched (it left the queue),
 *   each step its passage reaches, a PR raised, merged or closed, a screenshot, a report
 *   (a document) and a preview. The first view is the baseline: what is already true when
 *   Wheelhouse starts is not news. Only the captain's own workers' tasks; a second mate's
 *   are its own ship's to tell.
 * - **Sent.** `ShipEvents` sends them, only while this Mac is connected to a gateway with
 *   Fleet on and the captain shares that kind (Fleet → Membership, "Share with your
 *   fleets"), to the captain's current fleet only (the one the header's fleet chip shows,
 *   remembered here as the captain picks it), while it is a team fleet this ship is in
 *   and its Fleet chat is on, up to 25 at a time, a few seconds after they happen. When
 *   the gateway can't be reached it keeps them for a while and tries again, backing off;
 *   it never holds up anything else. A fleet that refuses them (403: its chat is off, or
 *   this ship may not post there) is told once in the log and skipped, its events dropped
 *   rather than retried, until a quiet try a while later finds it taking them again. A screenshot, a document or a
 *   preview goes as its name, type and link, never the file: a link to this computer
 *   opens only here, and Fleetyard marks it so.
 *
 * The switches and the current fleet are kept in `<config>/cloud/ship-events.json`.
 */

export const SHIP_EVENTS_SCHEMA = 'wheelhouse-ship-events.v1';

/** Events sent in one request, at most (Fleetyard takes 25). */
const BATCH = 25;
/** Events waiting to go, at most: the oldest are dropped first. */
const MAX_QUEUED = 500;
/** An event not sent within this long is dropped: it is no longer news. */
const MAX_AGE_MS = 60 * 60_000;
/** How long after an event the queue is sent, so a burst goes as one request. */
const GATHER_MS = 3_000;
/** The longest wait between tries while the gateway can't be reached. */
const MAX_BACKOFF_MS = 5 * 60_000;
/** How long a fleet that refused events is skipped before a quiet try. */
const MUTE_MS = 10 * 60_000;
/** Task ids remembered, at most. */
const MAX_TASKS = 2000;

/** Where a task stood at the last look. */
interface Seen {
	dispatched: boolean;
	step: string | null;
	pr: string | null;
	ended: 'merged' | 'closed' | null;
	shots: Set<string>;
	report: boolean;
	preview: string | null;
}

const FINAL = new Set(['landed', 'closed', 'done']);

/** The ship's own id for an event: the same happening always gets the same id. */
export const eventId = (...parts: string[]) =>
	'wh_' + createHash('sha256').update(parts.join('\n')).digest('base64url').slice(0, 40);

const MEDIA: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	svg: 'image/svg+xml'
};
const mediaOf = (name: string) => MEDIA[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? 'image/png';

/** A PR address as Fleetyard takes it: GitHub's, with its repo and number. */
function prOf(url: string) {
	const p = githubPull(url);
	return p ? { url, repo: `${p.owner}/${p.repo}`.toLowerCase(), number: p.number } : null;
}

export interface WatchOptions {
	/** This Wheelhouse's own address, which its screenshots' and reports' links start with. */
	origin: () => string;
	now?: () => number;
}

/** What is new in each fleet view, as ship events (see the top of this file). */
export class ShipEventWatch {
	private seen = new Map<string, Seen>();
	private baselined = false;
	private now: () => number;

	constructor(private opts: WatchOptions) {
		this.now = opts.now ?? Date.now;
	}

	observe(fleet: FleetView): OutgoingShipEvent[] {
		if (!fleet.collectedAt) return [];
		const at = this.now();
		const out: OutgoingShipEvent[] = [];
		for (const t of fleet.tasks) {
			const before = this.seen.get(t.id);
			const now = this.look(t, before);
			this.seen.set(t.id, now);
			if (this.baselined) out.push(...this.news(t, before ?? null, now, at));
		}
		if (this.seen.size > MAX_TASKS) {
			const live = new Set(fleet.tasks.map((t) => t.id));
			for (const id of this.seen.keys()) if (!live.has(id)) this.seen.delete(id);
		}
		this.baselined = true;
		return out;
	}

	private look(t: Task, before: Seen | undefined): Seen {
		const step = t.passage.steps[t.passage.current]?.label ?? null;
		const pr = t.pr?.url && prOf(t.pr.url) ? t.pr.url : null;
		const ended =
			pr && (t.status === 'landed' || t.mergedAt)
				? 'merged'
				: pr && t.status === 'closed'
					? 'closed'
					: null;
		return {
			dispatched: (before?.dispatched ?? false) || t.status !== 'queued',
			step,
			pr,
			ended,
			shots: new Set([...(before?.shots ?? []), ...t.shots.map((s) => s.name)]),
			report: t.hasReport,
			preview: t.preview?.url ?? null
		};
	}

	private news(t: Task, was: Seen | null, now: Seen, at: number): OutgoingShipEvent[] {
		const task = {
			id: t.id.slice(0, 128),
			title: (t.shortTitle || t.title || t.id).slice(0, 200),
			...(t.projectId && t.projectId !== 'unassigned' ? { project: t.projectId.slice(0, 100) } : {})
		};
		const out: OutgoingShipEvent[] = [];
		const add = (kind: ShipEventKind, key: string, extra: Partial<OutgoingShipEvent> = {}) =>
			out.push({ id: eventId(t.id, kind, key), kind, at, task, ...extra });
		// A task first seen already finished is history, not news.
		if (!was && FINAL.has(t.status)) return out;
		if (!now.dispatched) return out;
		if (!was?.dispatched) add('ship.task.dispatched', '');
		if (now.step && now.step !== was?.step)
			add('ship.task.step', now.step, {
				step: now.step.slice(0, 40),
				passage: t.passage.steps.slice(0, 12).map((s) => s.label.slice(0, 40))
			});
		if (now.pr && now.pr !== was?.pr) {
			const pr = prOf(now.pr);
			if (pr) add('ship.pr.raised', now.pr, { pr: { ...pr, title: task.title } });
		}
		if (now.pr && now.ended && now.ended !== was?.ended) {
			const pr = prOf(now.pr);
			if (pr) add(now.ended === 'merged' ? 'ship.pr.merged' : 'ship.pr.closed', now.pr, { pr });
		}
		const origin = this.opts.origin();
		if (was)
			for (const s of t.shots)
				if (!was.shots.has(s.name))
					add('ship.screenshot.added', s.name, {
						item: {
							name: (s.name.split('/').at(-1) || s.name).slice(0, 200),
							type: mediaOf(s.name),
							url: new URL(s.url, origin).href
						}
					});
		if (was && now.report && !was.report)
			add('ship.document.added', 'report', {
				item: {
					name: `Report: ${task.title}`.slice(0, 200),
					type: 'text/markdown',
					url: new URL(`/r/${encodeURIComponent(t.id)}`, origin).href
				}
			});
		if (was && now.preview && now.preview !== was.preview && URL.parse(now.preview)) {
			const u = new URL(now.preview);
			if (u.protocol === 'http:' || u.protocol === 'https:')
				add('ship.preview.ready', now.preview, {
					item: { name: `Preview of ${task.title}`.slice(0, 200), type: 'text/html', url: u.href }
				});
		}
		return out;
	}
}

/** Whether events go out now, and to which fleet (none, or the captain's current one). */
export type Readiness = { ok: true; fleets: string[] } | { ok: false; why: string };

export interface ShipEventsDeps {
	/**
	 * Whether events can go out now (connected, Fleet on, Fleet chat on), and to which
	 * fleet: the captain's current one, given the slug they last picked (null: not yet).
	 */
	ready: (current: string | null) => Promise<Readiness>;
	/** One `POST /v1/fleets/<slug>/comms/ships`. */
	send: (slug: string, events: OutgoingShipEvent[]) => Promise<FleetsResult<unknown>>;
	/** A PR's title from GitHub, for a PR raised; null when it can't be read. */
	prTitle?: (url: string) => Promise<string | null>;
	now?: () => number;
	log?: (m: string) => void;
}

interface Queued {
	event: OutgoingShipEvent;
	/** The fleets it has still to reach. */
	to: Set<string>;
	queuedAt: number;
}

/** A refusal that sending again won't change. */
const final = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429;

/** The sender (see the top of this file). */
export class ShipEvents {
	private queue: Queued[] = [];
	private kept: ShareSettings | null = null;
	private current: string | null = null;
	/** Fleets that refused events, skipped until then, and those already told in the log. */
	private muted = new Map<string, number>();
	private told = new Set<string>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private sending = false;
	private backoff = 0;
	private lastSentAt: string | null = null;
	private lastError: string | null = null;
	private lastWhy: string | null = null;
	private now: () => number;

	constructor(
		readonly file: string,
		private deps: ShipEventsDeps
	) {
		this.now = deps.now ?? Date.now;
	}

	async settings(): Promise<ShareSettings> {
		if (this.kept) return this.kept;
		let raw: unknown = null;
		try {
			raw = JSON.parse(await readFile(this.file, 'utf8'));
		} catch {
			raw = null;
		}
		this.kept = parseShare((raw as { settings?: unknown } | null)?.settings);
		const fleet = (raw as { fleet?: unknown } | null)?.fleet;
		this.current = typeof fleet === 'string' && fleet ? fleet.slice(0, 64) : null;
		return this.kept;
	}

	/** The fleet the captain last picked, which events go to; null until they picked one. */
	async fleet(): Promise<string | null> {
		await this.settings();
		return this.current;
	}

	/** The captain is looking at this fleet: events go there from now on. */
	async lookAt(slug: string): Promise<void> {
		const settings = await this.settings();
		if (!slug || slug === this.current) return;
		this.current = slug.slice(0, 64);
		await this.write(settings);
	}

	private async write(settings: ShareSettings): Promise<void> {
		await mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}.tmp`;
		await writeFile(
			tmp,
			JSON.stringify(
				{
					schema: SHIP_EVENTS_SCHEMA,
					settings,
					...(this.current ? { fleet: this.current } : {})
				},
				null,
				'\t'
			) + '\n',
			{ mode: 0o600 }
		);
		await rename(tmp, this.file);
	}

	private ask(): Promise<Readiness | null> {
		return this.deps.ready(this.current).catch(() => null);
	}

	private isMuted(slug: string): boolean {
		return (this.muted.get(slug) ?? 0) > this.now();
	}

	async save(next: unknown): Promise<ShareSettings> {
		const settings = parseShare(next);
		await this.settings();
		await this.write(settings);
		this.kept = settings;
		// Switched off, a kind waiting to go no longer goes.
		this.queue = this.queue.filter((q) => shares(settings, q.event.kind));
		return settings;
	}

	/** What Membership shows. */
	async view(): Promise<ShareView> {
		const settings = await this.settings();
		const ready = (await this.ask()) ?? ({ ok: false, why: null } as const);
		return {
			settings,
			sending: ready.ok && settings.on,
			why: ready.ok ? (settings.on ? null : 'Sharing is off.') : (ready.why ?? this.lastWhy),
			queued: this.queue.length,
			lastSentAt: this.lastSentAt,
			lastError: this.lastError
		};
	}

	/** Take what a fleet view showed: the kinds the captain shares, while events can go out. */
	async take(events: OutgoingShipEvent[]): Promise<void> {
		if (!events.length) return;
		const settings = await this.settings();
		const wanted = events.filter((e) => shares(settings, e.kind));
		if (!wanted.length) return;
		const ready = await this.ask();
		if (!ready?.ok) {
			this.lastWhy = ready?.why ?? null;
			return;
		}
		const to = ready.fleets.filter((slug) => !this.isMuted(slug));
		if (!to.length) return;
		const at = this.now();
		for (const event of wanted) this.queue.push({ event, to: new Set(to), queuedAt: at });
		if (this.queue.length > MAX_QUEUED) this.queue.splice(0, this.queue.length - MAX_QUEUED);
		this.schedule(GATHER_MS);
	}

	private schedule(ms: number) {
		if (this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = null;
			void this.flush();
		}, ms);
		this.timer.unref?.();
	}

	/** Send what is waiting. Resolves once this try is over, whatever came of it. */
	async flush(): Promise<void> {
		if (this.sending) return;
		this.sending = true;
		try {
			const cutoff = this.now() - MAX_AGE_MS;
			this.queue = this.queue.filter((q) => q.queuedAt >= cutoff && q.to.size);
			if (!this.queue.length) return;
			const ready = await this.ask();
			if (!ready?.ok) {
				// Disconnected or Fleet switched off: nothing waiting goes any more.
				this.lastWhy = ready?.why ?? null;
				this.queue = [];
				return;
			}
			await this.enrich();
			let failed = false;
			const slugs = new Set(this.queue.flatMap((q) => [...q.to]));
			for (const slug of slugs) {
				if (!ready.fleets.includes(slug) || this.isMuted(slug)) {
					for (const q of this.queue) q.to.delete(slug);
					continue;
				}
				const mine = this.queue.filter((q) => q.to.has(slug));
				for (let i = 0; i < mine.length; i += BATCH) {
					const batch = mine.slice(i, i + BATCH);
					const r = await this.deps
						.send(
							slug,
							batch.map((q) => q.event)
						)
						.catch((e): FleetsResult<unknown> => ({
							ok: false,
							status: 0,
							code: null,
							message: (e as Error)?.message ?? 'send failed',
							manage: null
						}));
					if (r.ok || final(r.status)) {
						for (const q of batch) q.to.delete(slug);
						if (r.ok) {
							this.lastSentAt = new Date(this.now()).toISOString();
							this.lastError = null;
							this.muted.delete(slug);
							this.told.delete(slug);
						} else if (r.status === 403) {
							// Its chat is off (or this ship may not post there): skip it a while,
							// dropping what waits for it, and say so once.
							this.lastError = r.message;
							this.muted.set(slug, this.now() + MUTE_MS);
							for (const q of this.queue) q.to.delete(slug);
							if (!this.told.has(slug)) {
								this.told.add(slug);
								this.deps.log?.(
									`ship events: not sending to ${slug} while it refuses them: ${r.message}`
								);
							}
							break;
						} else {
							this.lastError = r.message;
							this.deps.log?.(`ship events: ${slug} refused ${batch.length}: ${r.message}`);
						}
					} else {
						this.lastError = r.message;
						failed = true;
						break;
					}
				}
			}
			this.queue = this.queue.filter((q) => q.to.size);
			if (failed && this.queue.length) {
				this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff ? this.backoff * 2 : 5_000);
				this.schedule(this.backoff);
			} else this.backoff = 0;
		} finally {
			this.sending = false;
		}
	}

	/** A PR raised goes with its own title from GitHub, where it can be read (once). */
	private async enrich(): Promise<void> {
		const prTitle = this.deps.prTitle;
		if (!prTitle) return;
		for (const q of this.queue) {
			const e = q.event as OutgoingShipEvent & { titled?: boolean };
			if (e.kind !== 'ship.pr.raised' || !e.pr || e.titled) continue;
			const title = await prTitle(e.pr.url).catch(() => null);
			if (title) e.pr = { ...e.pr, title: title.slice(0, 200) };
			Object.defineProperty(e, 'titled', { value: true, enumerable: false });
		}
	}

	/** How many wait to go. */
	get queued(): number {
		return this.queue.length;
	}

	stop(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}
}
