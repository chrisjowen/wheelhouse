import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FleetsResult } from '../../fleets';
import {
	CLOSE_REASONS,
	fleetApprovalMessage,
	grantOf,
	MAX_REVIEW_MINUTES,
	panelPaths,
	REVIEW_ID,
	reviewLive,
	type CloseReason,
	type FleetVerdict,
	type PreviewReview,
	type PreviewReviewer,
	type ReviewGrant,
	type ReviewVerdict
} from '../../fleetreview';
import { packMessage, SEVERITY_WORDS, type PackLine, type Severity } from '../../livereview';

/**
 * The captain's requests for feedback from a fleet on a live preview
 * (lib/fleetreview.ts; wheelhouse-cloud docs/protocol.md §6.14
 * `…/preview-reviews`), kept in `<config>/cloud/comms/preview-reviews.json`
 * beside the comms logs, with each verdict that came back.
 *
 * - **Asked.** Only the captain, from their own browser session: Fleetyard
 *   answers with the review waiting for their passkey (`confirm`, a hand-off
 *   link), and nobody hears of it or can open it until they confirm.
 * - **Open.** While it is open and not past its end, the connector serves its
 *   reviewers' review relay sessions (`grants`), and nothing else of this
 *   computer to them.
 * - **Sent.** A reviewer's live review panel submits through the relay: the
 *   session and its screenshots are kept here, under the task's live review
 *   folder, the note for Firstmate is made in the reviewer's name, and
 *   Fleetyard hears only the verdict, the summary and the counts. The captain
 *   sees it first, and passes it to Firstmate themselves.
 * - **Closed.** Stopped by the captain, past its end, or its task landed:
 *   Fleetyard ends every review session, and the connector refuses the rest.
 */

export const PREVIEW_REVIEWS_SCHEMA = 'wheelhouse-preview-reviews.v1';
const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** Reviews kept, at most: the oldest closed ones go first. */
const MAX_KEPT = 100;
const MAX_SUMMARY = 300;

export interface PreviewReviewsDeps {
	call: <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<FleetsResult<T>>;
	/** Keep a submitted session and its screenshots: where they went. */
	save: (
		taskId: string,
		folder: string,
		session: unknown,
		shots: Record<string, string>
	) => Promise<{ dir: string; session: string; shots: Record<string, string> }>;
	now?: () => number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function line(v: unknown, max = 200): string | null {
	if (typeof v !== 'string') return null;
	// eslint-disable-next-line no-control-regex
	const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
	return s ? s.replace(/\s+/g, ' ').slice(0, max) : null;
}

function href(v: unknown): string | null {
	const s = line(v, 2000);
	const u = s ? URL.parse(s) : null;
	return u && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
}

/** A time from Fleetyard (milliseconds, or an ISO string) as an ISO string. */
function stamp(v: unknown): string | null {
	const n =
		typeof v === 'number' ? v : typeof v === 'string' && /^\d{9,16}$/.test(v) ? Number(v) : NaN;
	if (Number.isFinite(n) && n > 0) return new Date(n < 1e12 ? n * 1000 : n).toISOString();
	const s = line(v, 40);
	return s && !Number.isNaN(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : null;
}

const STATES = new Set(['pending', 'open', 'closed']);

function reviewer(v: unknown): PreviewReviewer | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 128);
	if (!id) return null;
	const given = isObj(v.verdict) ? v.verdict.verdict : null;
	return {
		id,
		name: line(v.name, 80) ?? line(v.login, 64) ?? 'Someone',
		login: line(v.login, 64),
		// Fleetyard's `reviewed` is a verdict sent.
		state:
			v.state === 'reviewed'
				? 'sent'
				: v.state === 'opened' || v.state === 'removed'
					? v.state
					: 'asked',
		openedAt: stamp(v.openedAt),
		verdict: given === 'approve' || given === 'changes' ? given : null
	};
}

/**
 * Fleetyard's `<review>` (wheelhouse-cloud src/previews/service.ts `view`), with the
 * `confirm` page an answer carries beside it: the parts Fleetyard owns (who, when,
 * its state and links).
 */
export function parseGatewayReview(v: unknown): {
	id: string;
	fleet: { slug: string; name: string };
	state: PreviewReview['state'];
	reviewers: PreviewReviewer[];
	expiresAt: string | null;
	createdAt: string | null;
	closedAt: string | null;
	closeReason: CloseReason | null;
	url: string | null;
	confirm: string | null;
	asker: { id: string; name: string } | null;
} | null {
	const r = isObj(v) && isObj(v.review) ? v.review : v;
	if (!isObj(r)) return null;
	const id = line(r.id, 64);
	if (!id || !REVIEW_ID.test(id)) return null;
	const fleet = isObj(r.fleet) ? r.fleet : {};
	const slug = line(fleet.slug, 64);
	if (!slug || !SLUG.test(slug)) return null;
	const asker = isObj(r.asker) ? r.asker : null;
	const askerId = asker ? line(asker.id, 128) : null;
	const reason = r.closedReason ?? r.closeReason;
	return {
		id,
		fleet: { slug, name: line(fleet.name, 80) ?? slug },
		state: STATES.has(r.state as string) ? (r.state as PreviewReview['state']) : 'pending',
		reviewers: Array.isArray(r.reviewers)
			? r.reviewers
					.slice(0, 64)
					.map(reviewer)
					.filter((x): x is PreviewReviewer => x !== null)
			: [],
		expiresAt: stamp(r.endsAt ?? r.expiresAt),
		createdAt: stamp(r.createdAt),
		closedAt: stamp(r.closedAt),
		closeReason: CLOSE_REASONS.includes(reason as CloseReason) ? (reason as CloseReason) : null,
		url: href(r.url),
		confirm: isObj(v) ? href(v.confirm) : null,
		asker: asker && askerId ? { id: askerId, name: line(asker.name, 80) ?? 'Someone' } : null
	};
}

interface Kept {
	schema: typeof PREVIEW_REVIEWS_SCHEMA;
	reviews: PreviewReview[];
}

const empty = (): Kept => ({ schema: PREVIEW_REVIEWS_SCHEMA, reviews: [] });

function parseKept(v: unknown): Kept {
	if (!isObj(v) || v.schema !== PREVIEW_REVIEWS_SCHEMA || !Array.isArray(v.reviews)) return empty();
	return {
		schema: PREVIEW_REVIEWS_SCHEMA,
		reviews: v.reviews.filter(
			(r): r is PreviewReview => isObj(r) && typeof r.id === 'string' && REVIEW_ID.test(r.id)
		)
	};
}

/** What the captain asks for, from the request sheet. */
export interface ReviewAsk {
	fleet: string;
	task: { id: string; title: string; project: string | null };
	preview: string;
	/** The port of the task's recording copy, the one port reviewers reach. */
	proxyPort: number;
	note: string;
	reviewers: string[] | 'everyone';
	minutes: number;
	lookOnly: boolean;
	scribe: boolean;
	/** Where Fleetyard sends the captain back after the passkey (this Wheelhouse's page). */
	back: string;
}

/** What a reviewer's panel submits, checked. */
export type Submission =
	| { verdict: 'approve'; notes: string[]; stats: Stats }
	| {
			verdict: 'changes';
			summary: string;
			duration: number;
			lines: (Omit<PackLine, 'shot'> & { shotId: string | null })[];
			errors: string[];
			openQuestions: string[];
			stats: Stats;
			session: unknown;
			shots: Record<string, string>;
	  };
interface Stats {
	remarks: number;
	clicks: number;
	pages: number;
	duration: number;
}

const SEVERITIES = new Set(Object.keys(SEVERITY_WORDS));
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const whole = (v: unknown) =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
const strings = (v: unknown, n: number, max: number) =>
	Array.isArray(v)
		? v
				.filter((x): x is string => typeof x === 'string' && !!x.trim())
				.slice(0, n)
				.map((x) => x.slice(0, max))
		: [];

/** A panel's submission, checked and bounded; or why it is refused. */
export function readSubmission(
	v: unknown
): { ok: true; value: Submission } | { ok: false; error: string } {
	if (!isObj(v)) return { ok: false, error: 'Nothing was sent.' };
	const st = isObj(v.stats) ? v.stats : {};
	const stats: Stats = {
		remarks: whole(st.remarks),
		clicks: whole(st.clicks),
		pages: whole(st.pages),
		duration: whole(st.duration)
	};
	if (v.verdict === 'approve') {
		return { ok: true, value: { verdict: 'approve', notes: strings(v.notes, 50, 2000), stats } };
	}
	if (v.verdict !== 'changes') return { ok: false, error: 'Approve, or request changes.' };
	const lines = Array.isArray(v.lines) ? v.lines.slice(0, 40) : [];
	const checked: Extract<Submission, { verdict: 'changes' }>['lines'] = [];
	for (const l of lines) {
		if (!isObj(l)) continue;
		const title = text(l.title, 300).trim();
		if (!title) continue;
		checked.push({
			severity: (SEVERITIES.has(l.severity as string) ? l.severity : 'should') as Severity,
			title,
			detail: text(l.detail, 2000),
			where: typeof l.where === 'string' ? l.where.slice(0, 300) : null,
			quote: text(l.quote, 1000),
			at: typeof l.at === 'string' && /^\d{1,3}:\d{2}$/.test(l.at) ? l.at : null,
			shotId:
				typeof l.shotId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(l.shotId) ? l.shotId : null
		});
	}
	if (!checked.length) return { ok: false, error: 'There are no points to send.' };
	const shots: Record<string, string> = {};
	if (isObj(v.shots)) {
		for (const [k, s] of Object.entries(v.shots).slice(0, 40)) {
			if (/^[A-Za-z0-9_-]{1,40}$/.test(k) && typeof s === 'string') shots[k] = s;
		}
	}
	return {
		ok: true,
		value: {
			verdict: 'changes',
			summary: text(v.summary, 2000),
			duration: whole(v.duration),
			lines: checked,
			errors: strings(v.errors, 40, 400),
			openQuestions: strings(v.openQuestions, 20, 400),
			stats,
			session: v.session ?? null,
			shots
		}
	};
}

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; message: string };

export class PreviewReviews {
	private kept: Kept | null = null;
	private writing: Promise<void> = Promise.resolve();
	private now: () => number;

	constructor(
		private file: string,
		private deps: PreviewReviewsDeps
	) {
		this.now = deps.now ?? Date.now;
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
		const text = JSON.stringify(this.kept ?? empty(), null, '\t') + '\n';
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

	private async keep(r: PreviewReview): Promise<void> {
		const kept = await this.load();
		kept.reviews = [r, ...kept.reviews.filter((x) => x.id !== r.id)];
		if (kept.reviews.length > MAX_KEPT) {
			const open = kept.reviews.filter((x) => x.state !== 'closed');
			const closed = kept.reviews.filter((x) => x.state === 'closed');
			kept.reviews = [...open, ...closed].slice(0, MAX_KEPT);
		}
		await this.save();
	}

	/** Every review kept, newest first, those past their end closed first. */
	async list(): Promise<PreviewReview[]> {
		const kept = await this.load();
		let changed = false;
		for (const r of kept.reviews) {
			if (r.state !== 'closed' && Date.parse(r.expiresAt) <= this.now()) {
				r.state = 'closed';
				r.closedAt = new Date(this.now()).toISOString();
				r.closeReason = 'ended';
				changed = true;
			}
		}
		if (changed) await this.save();
		return kept.reviews.map((r) => structuredClone(r));
	}

	async get(id: string): Promise<PreviewReview | null> {
		return (await this.list()).find((r) => r.id === id) ?? null;
	}

	/** The reviews for a task, newest first. */
	async forTask(taskId: string): Promise<PreviewReview[]> {
		return (await this.list()).filter((r) => r.task.id === taskId);
	}

	/** The open reviews' grants, for the connector; `ports` names each review's recording copy. */
	async grants(ports: (r: PreviewReview) => number[]): Promise<ReviewGrant[]> {
		return (await this.list())
			.filter((r) => reviewLive(r, this.now()))
			.map((r) => grantOf(r, ports(r)));
	}

	/** Ask the fleet: Fleetyard keeps it waiting for the captain's passkey (`confirm`). */
	async ask(a: ReviewAsk): Promise<Result<PreviewReview>> {
		if (!SLUG.test(a.fleet))
			return { ok: false, status: 400, message: 'Choose one of your fleets.' };
		if (a.reviewers !== 'everyone' && !a.reviewers.length)
			return { ok: false, status: 400, message: 'Pick at least one person.' };
		const minutes = Math.min(Math.max(Math.round(a.minutes), 15), MAX_REVIEW_MINUTES);
		const start = URL.parse(a.preview);
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(a.fleet)}/preview-reviews`,
			{
				clientId: `${a.task.id}-${this.now().toString(36)}`
					.replace(/[^A-Za-z0-9_-]/g, '-')
					.slice(-64),
				task: {
					id: a.task.id,
					title: a.task.title,
					...(a.task.project ? { project: a.task.project } : {})
				},
				preview: { url: a.preview, path: start ? `${start.pathname}${start.search}` : '/' },
				proxyPort: a.proxyPort,
				panel: { paths: panelPaths(a.task.id, a.scribe) },
				reviewers: a.reviewers === 'everyone' ? { fleet: true } : { people: a.reviewers },
				allow: { interact: !a.lookOnly, scribe: a.scribe },
				minutes,
				note: a.note.slice(0, 500)
			}
		);
		if (!got.ok) return { ok: false, status: got.status || 502, message: got.message };
		const g = parseGatewayReview(got.value);
		if (!g) return { ok: false, status: 502, message: 'Fleetyard’s answer could not be read.' };
		const now = new Date(this.now()).toISOString();
		const r: PreviewReview = {
			id: g.id,
			fleet: g.fleet,
			state: g.state,
			task: a.task,
			preview: a.preview,
			note: a.note.slice(0, 1000),
			reviewers: g.reviewers,
			lookOnly: a.lookOnly,
			scribe: a.scribe,
			createdAt: g.createdAt ?? now,
			expiresAt: g.expiresAt ?? new Date(this.now() + minutes * 60_000).toISOString(),
			closedAt: null,
			closeReason: null,
			url: g.url,
			confirm: g.confirm ? withReturn(g.confirm, a.back) : null,
			proxyPort: a.proxyPort,
			asker: g.asker,
			verdicts: []
		};
		await this.keep(r);
		return { ok: true, value: structuredClone(r) };
	}

	/** Fleetyard's word on a review now (after the passkey, or to see who opened it). */
	async refresh(id: string): Promise<Result<PreviewReview>> {
		const r = await this.get(id);
		if (!r) return { ok: false, status: 404, message: 'There is no such review here.' };
		const got = await this.deps.call<unknown>(
			'GET',
			`/v1/fleets/${encodeURIComponent(r.fleet.slug)}/preview-reviews/${id}`
		);
		if (!got.ok) return { ok: false, status: got.status || 502, message: got.message };
		return this.merge(r, got.value);
	}

	private async merge(r: PreviewReview, v: unknown): Promise<Result<PreviewReview>> {
		const g = parseGatewayReview(v);
		if (!g || g.id !== r.id)
			return { ok: false, status: 502, message: 'Fleetyard’s answer could not be read.' };
		// Closed here stays closed: Fleetyard only hears it later.
		const next: PreviewReview = {
			...r,
			fleet: g.fleet,
			state: r.state === 'closed' ? 'closed' : g.state,
			reviewers: g.reviewers.map((x) => {
				// Removed here stays removed, whatever Fleetyard says: this computer refuses them.
				if (r.reviewers.some((y) => y.id === x.id && y.state === 'removed'))
					return { ...x, state: 'removed' as const };
				const sent = r.verdicts.find((v) => v.reviewer.id === x.id);
				return sent && x.state !== 'removed'
					? { ...x, state: 'sent' as const, verdict: sent.verdict }
					: x;
			}),
			expiresAt: g.expiresAt ?? r.expiresAt,
			closedAt: r.closedAt ?? g.closedAt,
			closeReason: r.closeReason ?? g.closeReason,
			url: g.url ?? r.url,
			confirm: g.state === 'pending' ? (r.confirm ?? g.confirm) : null,
			asker: g.asker ?? r.asker
		};
		await this.keep(next);
		return { ok: true, value: structuredClone(next) };
	}

	/** Open until `minutes` from now, within the fleet's cap (Fleetyard checks it). */
	async extend(id: string, minutes: number): Promise<Result<PreviewReview>> {
		const r = await this.get(id);
		if (!r || !reviewLive(r, this.now()))
			return { ok: false, status: 409, message: 'This review is not open.' };
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(r.fleet.slug)}/preview-reviews/${id}`,
			{ minutes: Math.min(Math.max(Math.round(minutes), 5), MAX_REVIEW_MINUTES) }
		);
		if (!got.ok) return { ok: false, status: got.status || 502, message: got.message };
		return this.merge(r, got.value);
	}

	/** One reviewer out: their sessions end, and the connector refuses them from now. */
	async remove(id: string, who: string): Promise<Result<PreviewReview>> {
		const r = await this.get(id);
		if (!r) return { ok: false, status: 404, message: 'There is no such review here.' };
		// Refused here first, whatever Fleetyard says.
		r.reviewers = r.reviewers.map((x) => (x.id === who ? { ...x, state: 'removed' } : x));
		await this.keep(r);
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(r.fleet.slug)}/preview-reviews/${id}`,
			{ remove: [who] }
		);
		if (!got.ok) return { ok: false, status: got.status || 502, message: got.message };
		return this.merge(r, got.value);
	}

	/** Stop sharing: closed here at once, then on Fleetyard, which ends every review session. */
	async close(id: string, reason: CloseReason): Promise<Result<PreviewReview>> {
		const r = await this.get(id);
		if (!r) return { ok: false, status: 404, message: 'There is no such review here.' };
		if (r.state !== 'closed') {
			r.state = 'closed';
			r.closedAt = new Date(this.now()).toISOString();
			r.closeReason = reason;
			await this.keep(r);
		}
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(r.fleet.slug)}/preview-reviews/${id}/close`,
			{ reason }
		);
		if (!got.ok) return { ok: false, status: got.status || 502, message: got.message };
		return this.merge(r, got.value);
	}

	/** A reviewer opened it (the landing page): shown on the captain's strip at once. */
	async opened(id: string, who: { id: string; name: string }): Promise<void> {
		const r = await this.get(id);
		if (!r) return;
		const x = r.reviewers.find((x) => x.id === who.id);
		if (!x || x.state !== 'asked') return;
		x.state = 'opened';
		x.openedAt = new Date(this.now()).toISOString();
		await this.keep(r);
	}

	/**
	 * A reviewer's panel submitted: keep the session here, make the note in their
	 * name, then tell Fleetyard the verdict (only the summary and counts leave this
	 * computer). A second submission from the same reviewer replaces the first.
	 */
	async submit(
		id: string,
		who: { id: string; name: string },
		s: Submission,
		proof: string
	): Promise<Result<{ review: PreviewReview; verdict: ReviewVerdict; delivered: string | null }>> {
		const r = await this.get(id);
		if (!r || !reviewLive(r, this.now()))
			return { ok: false, status: 409, message: 'This review has ended.' };
		const reviewer = r.reviewers.find((x) => x.id === who.id && x.state !== 'removed');
		if (!reviewer)
			return { ok: false, status: 403, message: 'This review was not shared with you.' };
		const from = { name: who.name || reviewer.name, fleet: r.fleet.name };
		const sessionId = `fleet-${r.id}-${who.id}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120);
		let verdict: ReviewVerdict;
		const at = new Date(this.now()).toISOString();
		if (s.verdict === 'approve') {
			verdict = {
				reviewer: { id: who.id, name: from.name },
				verdict: 'approve',
				summary: s.notes[0]?.slice(0, MAX_SUMMARY) ?? 'Approved.',
				message: fleetApprovalMessage(r.task, r.preview, from, s.notes),
				points: s.notes.map((n) => ({
					severity: null,
					title: n.slice(0, 300),
					detail: '',
					where: null
				})),
				counts: {
					points: 0,
					remarks: s.stats.remarks,
					clicks: s.stats.clicks,
					pages: s.stats.pages,
					screenshots: 0,
					seconds: Math.round(s.stats.duration / 1000)
				},
				session: { id: sessionId, dir: null },
				at,
				passedAt: null
			};
		} else {
			const saved = await this.deps.save(r.task.id, sessionId, s.session, s.shots);
			const lines: PackLine[] = s.lines.map(({ shotId, ...l }) => ({
				...l,
				shot: shotId ? (saved.shots[shotId] ?? null) : null
			}));
			verdict = {
				reviewer: { id: who.id, name: from.name },
				verdict: 'changes',
				summary: s.summary.slice(0, MAX_SUMMARY),
				message: packMessage(
					r.task,
					r.preview,
					{ ...s.stats, duration: s.duration },
					{ summary: s.summary, lines, errors: s.errors, openQuestions: s.openQuestions },
					saved.session,
					from
				),
				points: lines.map((l) => ({
					severity: l.severity,
					title: l.title,
					detail: l.detail,
					where: l.where
				})),
				counts: {
					points: lines.length,
					remarks: s.stats.remarks,
					clicks: s.stats.clicks,
					pages: s.stats.pages,
					screenshots: Object.keys(saved.shots).length,
					seconds: Math.round(s.duration / 1000)
				},
				session: { id: sessionId, dir: saved.dir },
				at,
				passedAt: null
			};
		}
		r.verdicts = [...r.verdicts.filter((v) => v.reviewer.id !== who.id), verdict];
		reviewer.state = 'sent';
		reviewer.verdict = verdict.verdict;
		await this.keep(r);
		const got = await this.deps.call<unknown>(
			'POST',
			`/v1/fleets/${encodeURIComponent(r.fleet.slug)}/preview-reviews/${id}/verdict`,
			{
				clientId: `${sessionId}-${Date.parse(at).toString(36)}`
					.replace(/[^A-Za-z0-9_-]/g, '-')
					.slice(-64),
				reviewer: who.id,
				verdict: verdict.verdict,
				summary:
					verdict.summary || (verdict.verdict === 'approve' ? 'Approved.' : 'Changes requested.'),
				counts: verdict.counts,
				session: sessionId,
				proof
			}
		);
		return {
			ok: true,
			value: { review: structuredClone(r), verdict, delivered: got.ok ? null : got.message }
		};
	}

	/** The captain passed a verdict to Firstmate. */
	async passed(id: string, reviewerId: string): Promise<ReviewVerdict | null> {
		const r = await this.get(id);
		const v = r?.verdicts.find((x) => x.reviewer.id === reviewerId);
		if (!r || !v) return null;
		v.passedAt = new Date(this.now()).toISOString();
		await this.keep(r);
		return v;
	}

	/** The verdict a Fleetyard notification is about, by its session id. */
	async verdictFor(
		sessionId: string
	): Promise<{ review: PreviewReview; verdict: ReviewVerdict } | null> {
		for (const r of await this.list()) {
			const v = r.verdicts.find((x) => x.session.id === sessionId);
			if (v) return { review: r, verdict: v };
		}
		return null;
	}
}

/** The hand-off link with this Wheelhouse's page as where to come back to. */
function withReturn(confirm: string, back: string): string {
	const u = URL.parse(confirm);
	if (!u) return confirm;
	if (!u.searchParams.has('return')) u.searchParams.set('return', back);
	return u.href;
}

/** A verdict's word for the captain. */
export const verdictWords = (v: FleetVerdict) =>
	v === 'approve' ? 'approves' : 'requests changes';
