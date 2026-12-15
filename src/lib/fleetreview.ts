/**
 * Request feedback from fleet: the captain shares a task's live preview with
 * people in one of their fleets, who review it in Wheelhouse's own live review
 * (lib/livereview.ts), relayed from this computer through the fleet's gateway.
 * Only the submit step differs: their pack or approval comes back to the captain
 * (a `verdict` card in the Fleet thread), never to their own Firstmate, and the
 * captain passes it on.
 *
 * The gateway opens a **review relay session** for each reviewer: an ordinary
 * relay session on this machine, owned by the reviewer, whose relay context names
 * the review (wheelhouse-cloud docs/protocol.md §6.2 `relay.review`). The
 * connector stamps the review and the reviewer the gateway verified on each
 * request (`X-Wheelhouse-Fleet-Review`, `X-Wheelhouse-Fleet-Reviewer`, after
 * dropping any the browser sent), and both it and Wheelhouse's own hooks let
 * such a session reach only what `reviewPath` allows: the review's recording
 * copy of the preview, and the live review's panel with the calls it makes for
 * that task.
 *
 * This module is the part the browser, the server and the connector share.
 */

/** A review's id, as Fleetyard makes it. */
export const REVIEW_ID = /^prv_[A-Za-z0-9]{4,40}$/;

/**
 * The headers the connector stamps on a review relay session's requests, from the
 * relay context the gateway verified (wheelhouse-cloud docs/preview-reviews.md,
 * "Who submitted"), after dropping every `x-wheelhouse-fleet*` header that came
 * with the request. The name is percent-encoded; the proof is what Fleetyard
 * wants back with the reviewer's verdict.
 */
export const REVIEW_HEADER = 'x-wheelhouse-fleet-review';
export const REVIEWER_HEADER = 'x-wheelhouse-fleet-reviewer';
export const REVIEWER_NAME_HEADER = 'x-wheelhouse-fleet-reviewer-name';
export const REVIEWER_LOGIN_HEADER = 'x-wheelhouse-fleet-reviewer-login';
export const ACCESS_HEADER = 'x-wheelhouse-fleet-access';
export const PROOF_HEADER = 'x-wheelhouse-fleet-proof';
/** Every header under this prefix is the connector's: a browser's own is dropped. */
export const FLEET_HEADER_PREFIX = 'x-wheelhouse-fleet';

/** How long a review may stay open, at most, unless the fleet allows less (3 days). */
export const MAX_REVIEW_MINUTES = 3 * 24 * 60;

/** The lengths the captain picks from, in minutes. */
export const REVIEW_LENGTHS: { minutes: number; label: string }[] = [
	{ minutes: 60, label: '1 hour' },
	{ minutes: 8 * 60, label: '8 hours' },
	{ minutes: 24 * 60, label: '24 hours' },
	{ minutes: 3 * 24 * 60, label: '3 days' }
];

export type ReviewState = 'pending' | 'open' | 'closed';
export type ReviewerState = 'asked' | 'opened' | 'sent' | 'removed';
export type FleetVerdict = 'approve' | 'changes';
/**
 * Why one closed: the captain stopped it, its time ran out, its task landed, its
 * preview stopped, it was never confirmed or the confirm was cancelled, the captain
 * left the fleet, or this computer was taken out of it.
 */
export type CloseReason =
	| 'stopped'
	| 'ended'
	| 'landed'
	| 'preview_stopped'
	| 'unconfirmed'
	| 'cancelled'
	| 'asker_left'
	| 'machine_gone';
export const CLOSE_REASONS: readonly CloseReason[] = [
	'stopped',
	'ended',
	'landed',
	'preview_stopped',
	'unconfirmed',
	'cancelled',
	'asker_left',
	'machine_gone'
];
/** A closed request in the captain's words. */
export const CLOSE_WORDS: Record<CloseReason, string> = {
	stopped: 'You stopped sharing it',
	ended: 'Its time ran out',
	landed: 'Its task landed, so sharing stopped',
	preview_stopped: 'The preview stopped',
	unconfirmed: 'It was never confirmed with your passkey',
	cancelled: 'You cancelled it on Fleetyard',
	asker_left: 'You left the fleet',
	machine_gone: 'This computer left the fleet'
};

export interface PreviewReviewer {
	id: string;
	name: string;
	login: string | null;
	state: ReviewerState;
	openedAt: string | null;
	verdict: FleetVerdict | null;
}

/** A verdict that came back, kept on this computer beside its session. */
export interface ReviewVerdict {
	reviewer: { id: string; name: string };
	verdict: FleetVerdict;
	summary: string;
	/** The note Firstmate gets on Pass to Firstmate: the pack message, or the approval, in the reviewer's name. */
	message: string;
	points: { severity: string | null; title: string; detail: string; where: string | null }[];
	counts: {
		points: number;
		remarks: number;
		clicks: number;
		pages: number;
		screenshots: number;
		seconds: number;
	};
	/** The session's folder on this computer, and its id, which Fleetyard's notification names. */
	session: { id: string; dir: string | null };
	at: string;
	/** When the captain passed it to Firstmate. */
	passedAt: string | null;
}

/** One request for feedback, as Wheelhouse keeps it (and the pages read it). */
export interface PreviewReview {
	id: string;
	fleet: { slug: string; name: string };
	state: ReviewState;
	task: { id: string; title: string; project: string | null };
	/** The preview it shares, on this computer. */
	preview: string;
	note: string;
	reviewers: PreviewReviewer[];
	/** Reviewers can look and scroll, but not click or type in the app. */
	lookOnly: boolean;
	/** Reviewers can talk with the scribe, which runs here, on the captain's allowance. */
	scribe: boolean;
	createdAt: string;
	expiresAt: string;
	closedAt: string | null;
	closeReason: CloseReason | null;
	/** The review on Fleetyard: where reviewers open it. */
	url: string | null;
	/** Where the captain confirms it with their passkey, while it waits for that. */
	confirm: string | null;
	/** The port of the task's recording copy, which Fleetyard's grant names. */
	proxyPort: number | null;
	/** The captain, as Fleetyard names them to reviewers. */
	asker: { id: string; name: string } | null;
	verdicts: ReviewVerdict[];
}

/** What a fleet member's live review panel is told of the review (`…/preview-reviews/<id>/panel`). */
export interface FleetPanel {
	id: string;
	fleet: string;
	/** The captain who asked, by the name Fleetyard knows them by. */
	asker: string | null;
	reviewer: string;
	/** The review on Fleetyard, where the reviewer goes back to. */
	away: string | null;
	scribe: boolean;
	lookOnly: boolean;
	note: string;
	/** The relay's preview template, which the panel checks the page's origin against. */
	preview: string | null;
}

/** What the connector needs to serve a review relay session (from `/api/cloud/previews`). */
export interface ReviewGrant {
	id: string;
	task: string;
	/** The reviewers' Fleetyard user ids, removed ones left out. */
	reviewers: string[];
	/** Milliseconds since the epoch. */
	expiresAt: number;
	lookOnly: boolean;
	scribe: boolean;
	/** The ports of the review's recording copy of the preview. */
	ports: number[];
}

/** Whether a review is open to its reviewers now. */
export const reviewLive = (r: Pick<PreviewReview, 'state' | 'expiresAt'>, now = Date.now()) =>
	r.state === 'open' && Date.parse(r.expiresAt) > now;

/** The grant for an open review, which the connector checks each request against. */
export function grantOf(r: PreviewReview, ports: number[]): ReviewGrant {
	return {
		id: r.id,
		task: r.task.id,
		reviewers: r.reviewers.filter((x) => x.state !== 'removed').map((x) => x.id),
		expiresAt: Date.parse(r.expiresAt),
		lookOnly: r.lookOnly,
		scribe: r.scribe,
		ports
	};
}

/** Read a grant list (the connector reads it from Wheelhouse's server). */
export function parseGrants(v: unknown): ReviewGrant[] {
	if (!Array.isArray(v)) return [];
	const out: ReviewGrant[] = [];
	for (const g of v.slice(0, 64)) {
		if (typeof g !== 'object' || g === null) continue;
		const x = g as Record<string, unknown>;
		if (typeof x.id !== 'string' || !REVIEW_ID.test(x.id)) continue;
		if (typeof x.task !== 'string' || !x.task || x.task.length > 200) continue;
		if (typeof x.expiresAt !== 'number' || !Number.isFinite(x.expiresAt)) continue;
		out.push({
			id: x.id,
			task: x.task,
			reviewers: Array.isArray(x.reviewers)
				? x.reviewers.filter((r): r is string => typeof r === 'string' && r.length <= 128)
				: [],
			expiresAt: x.expiresAt,
			lookOnly: x.lookOnly !== false,
			scribe: x.scribe === true,
			ports: Array.isArray(x.ports)
				? x.ports.filter((p): p is number => Number.isInteger(p) && p > 0 && p < 65536)
				: []
		});
	}
	return out;
}

const SAFE = new Set(['GET', 'HEAD']);

/** Static files the live review's panel loads from Wheelhouse. */
const APP_ASSETS = /^\/(?:_app\/[^?#]*|favicon\.svg|apple-touch-icon\.png)(?:\?.*)?$/;
/**
 * Vite's own while Wheelhouse is served with `vite dev` (the fleet preview): its
 * client, modules and dependencies. Never under a built Wheelhouse, which has none.
 */
const DEV_ASSETS = /^\/(?:@vite\/|@id\/|@fs\/|node_modules\/|src\/|\.svelte-kit\/)/;

/**
 * Whether a review relay session may make this request, or why not: on the
 * review's recording copy (a `port` target), anything while reviewers may
 * click and type, else only GET and HEAD and no WebSocket; on Wheelhouse itself
 * (`app`), only the task's live review panel and its calls,
 * the review's own submit, the scribe's voice when the scribe is on, and the
 * panel's static files. `path` is the request target, percent-decoded or not.
 */
export function reviewPath(
	grant: ReviewGrant,
	target: { kind: 'app' } | { kind: 'port'; port: number },
	method: string,
	path: string,
	opts: { websocket?: boolean; devAssets?: boolean } = {}
): string | null {
	if (target.kind === 'port') {
		if (!grant.ports.includes(target.port)) return 'That port is not this review’s preview.';
		if (grant.lookOnly && (opts.websocket || !SAFE.has(method)))
			return 'This review is look only: clicking and typing in the app are off.';
		return null;
	}
	if (opts.websocket) {
		return opts.devAssets && path.startsWith('/')
			? null
			: 'A review cannot open a socket to Wheelhouse.';
	}
	let p = path;
	try {
		p = decodeURIComponent(path);
	} catch {
		return 'The address is malformed.';
	}
	if (p.includes('..') || p.includes('\\') || p.startsWith('//'))
		return 'The address is malformed.';
	const bare = p.split('?')[0];
	const task = escapeRe(grant.task);
	const id = escapeRe(grant.id);
	if (SAFE.has(method)) {
		if (APP_ASSETS.test(p)) return null;
		if (opts.devAssets && DEV_ASSETS.test(p)) return null;
		if (new RegExp(`^/live-review/${task}(?:/__data\\.json)?$`).test(bare)) return null;
		if (new RegExp(`^/api/fleet/preview-reviews/${id}/panel$`).test(bare)) return null;
	}
	if (method === 'POST') {
		if (new RegExp(`^/api/tasks/${task}/livereview$`).test(bare)) return null;
		if (new RegExp(`^/api/fleet/preview-reviews/${id}/submit$`).test(bare)) return null;
		if (grant.scribe && bare === '/api/voice/speak') return null;
	}
	return 'A review reaches only its preview and its live review panel.';
}

/**
 * The path prefixes on Wheelhouse a review's grant names to Fleetyard (its
 * `panel.paths`), which the gateway holds the reviewers' sessions to as well:
 * the task's live review panel and its calls, the reviews' own routes (panel and
 * submit), the panel's static files, and the scribe's voice while it is on.
 * Wheelhouse's own check (`reviewPath`) is narrower still.
 */
export function panelPaths(task: string, scribe: boolean): string[] {
	const t = encodeURIComponent(task);
	return [
		`/live-review/${t}`,
		`/api/tasks/${t}/livereview`,
		'/api/fleet/preview-reviews/',
		'/_app/',
		'/favicon.svg',
		...(scribe ? ['/api/voice/speak'] : [])
	];
}

/** Whether a grant lets this reviewer in now, or why not. */
export function grantRefusal(
	grant: ReviewGrant | undefined,
	reviewer: string,
	now = Date.now()
): string | null {
	if (!grant) return 'This review is not open on this computer.';
	if (grant.expiresAt <= now) return 'This review has ended.';
	if (!grant.reviewers.includes(reviewer)) return 'This review was not shared with you.';
	return null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Priya Shah", "Priya Shah and Tom Reed", "Priya Shah, Tom Reed and Mei Lin". */
export function names(list: string[]): string {
	if (list.length <= 2) return list.join(' and ');
	return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/**
 * The note an approval from a fleet member goes to Firstmate as, on Pass to
 * Firstmate: their notes for the task's worker. It is not the captain's go for
 * the pull request; the captain gives that themselves.
 */
export function fleetApprovalMessage(
	task: { id: string; title: string },
	url: string,
	from: { name: string; fleet: string },
	notes: string[]
): string {
	const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
	const out = [
		`Preview approved for ${task.id} (${tidy(task.title)}) by ${tidy(from.name)} on ${tidy(from.fleet)}, in a live review relayed through the fleet (${url}).`,
		'This is their verdict for the captain, not the captain’s go for the pull request.'
	];
	if (notes.length) {
		out.push(
			'',
			`Notes ${tidy(from.name)} took (not blocking):`,
			...notes.map((n) => `- ${tidy(n)}`)
		);
	}
	out.push(
		'',
		'Firstmate: pass any notes to this task’s worker, the same task (start no new one). You may add notes of your own, marked as yours.'
	);
	return out.join('\n');
}
