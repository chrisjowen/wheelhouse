// The GitHub preset (docs/notifications.md, "External sources, with GitHub as the example"): a repo's or
// an org's webhook, with a secret, pointed at a source's path. GitHub signs the raw body with
// HMAC-SHA256 (`X-Hub-Signature-256`) and names each delivery (`X-GitHub-Delivery`), which is the only
// replay guard: it sends no timestamp. Its kind is `github.<X-GitHub-Event>.<action>`. Fleetyard never
// keeps the body: an accepted delivery is cut down here to a small normalised event, from named fields
// only, each cut to its limit and dropped when it looks like a secret.
import crypto from 'node:crypto';
import { looksSecret } from '../teams/facts.js';

/** The kinds a GitHub source offers, as Add a source ticks them, with what each is in words. */
export const GITHUB_KINDS = [
	{ kind: 'github.pull_request.opened', label: 'PR opened', event: 'pull_request', action: 'opened' },
	{ kind: 'github.pull_request.review_requested', label: 'Review requested', event: 'pull_request', action: 'review_requested' },
	{ kind: 'github.pull_request.closed', label: 'PR merged or closed', event: 'pull_request', action: 'closed' },
	{ kind: 'github.workflow_run.completed', label: 'Workflow finished', event: 'workflow_run', action: 'completed' },
	{ kind: 'github.release.published', label: 'Release published', event: 'release', action: 'published' }
] as const;
export type GithubKind = (typeof GITHUB_KINDS)[number]['kind'];
export const isGithubKind = (v: unknown): v is GithubKind => GITHUB_KINDS.some((k) => k.kind === v);
/** The GitHub events to pick in its webhook's "Let me select individual events". */
export const GITHUB_EVENTS = ['Pull requests', 'Workflow runs', 'Releases'] as const;

/** A GitHub delivery's signature header for a body: `sha256=<hex>`. */
export const githubSignature = (secret: string, body: Buffer | string) => `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;

/** Checks `X-Hub-Signature-256` on the raw bytes against each secret, in constant time. */
export function checkGithubSignature(header: string | undefined, body: Buffer, secrets: readonly string[]): 'ok' | 'bad' {
	const m = /^sha256=([0-9a-f]{64})$/.exec(header ?? '');
	if (!m) return 'bad';
	const sig = Buffer.from(m[1]!, 'hex');
	return secrets.some((secret) => crypto.timingSafeEqual(sig, crypto.createHmac('sha256', secret).update(body).digest())) ? 'ok' : 'bad';
}

const WORD = /^[a-z][a-z0-9_]{0,39}$/;

/** The kind of a GitHub delivery: `github.<event>.<action>`, `github.<event>` with no action, `github.ping`; undefined for an event name that isn't one. */
export function githubKind(event: string | undefined, payload: Record<string, unknown> | undefined): string | undefined {
	if (!event || !WORD.test(event)) return undefined;
	if (event === 'ping') return 'github.ping';
	const action = payload?.action;
	return typeof action === 'string' && WORD.test(action) ? `github.${event}.${action}` : `github.${event}`;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** A short field, kept only when it is plain words and doesn't look like a secret. */
const str = (v: unknown, max = 200): string | undefined => {
	if (typeof v !== 'string') return undefined;
	const s = v.trim().replace(/\s+/g, ' ').slice(0, max);
	return s && !looksSecret(s) ? s : undefined;
};
const login = (v: unknown) => {
	const s = str(obj(v).login, 39);
	return s && /^[A-Za-z0-9-]+(?:\[bot\])?$/.test(s) ? s : undefined;
};
const url = (v: unknown) => {
	const s = str(v, 2048);
	return s && /^https:\/\/[^\s]+$/.test(s) ? s : undefined;
};
const num = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined);
/** Drops what is undefined, so the event keeps only what GitHub said. */
const kept = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/**
 * A GitHub delivery cut down to its normalised event's actor and body (docs/notifications.md, "The
 * source's event kinds"). Anything not named here is dropped.
 */
export function normaliseGithub(kind: string, payload: Record<string, unknown>): { actor: { login?: string }; body: Record<string, unknown> } {
	const repo = str(obj(payload.repository).full_name, 140)?.toLowerCase();
	const actor = kept({ login: login(payload.sender) });
	if (kind === 'github.ping') return { actor, body: kept({ repo, org: str(obj(payload.organization).login, 39), hookId: num(payload.hook_id) }) };
	if (kind.startsWith('github.pull_request.')) {
		const p = obj(payload.pull_request);
		const pr = kept({
			number: num(p.number),
			title: str(p.title),
			url: url(p.html_url),
			author: login(p.user),
			draft: typeof p.draft === 'boolean' ? p.draft : undefined,
			base: str(obj(p.base).ref, 100),
			branch: str(obj(p.head).ref, 100)
		});
		const body: Record<string, unknown> = { repo, pr };
		if (kind === 'github.pull_request.review_requested') {
			const who = login(payload.requested_reviewer);
			body.requested = who ? [who] : [];
			const team = str(obj(payload.requested_team).slug, 100);
			if (team) body.requestedTeam = team;
		}
		if (kind === 'github.pull_request.closed') body.merged = p.merged === true;
		return { actor, body: kept(body) };
	}
	if (kind.startsWith('github.workflow_run.')) {
		const r = obj(payload.workflow_run);
		return {
			actor,
			body: kept({
				repo,
				run: kept({ name: str(r.name, 100), conclusion: str(r.conclusion, 30), url: url(r.html_url), branch: str(r.head_branch, 100), actor: login(r.actor) }),
				prs: (Array.isArray(r.pull_requests) ? r.pull_requests : []).map((x) => num(obj(x).number)).filter((n): n is number => !!n).slice(0, 10)
			})
		};
	}
	if (kind.startsWith('github.release.')) {
		const r = obj(payload.release);
		return { actor, body: kept({ repo, release: kept({ tag: str(r.tag_name, 100), name: str(r.name), url: url(r.html_url), author: login(r.author) }) }) };
	}
	return { actor, body: kept({ repo }) };
}

/** Who a sample event names: the repo, whoever opened the PR, whoever is asked to review it. */
export interface SampleCast {
	repo: string;
	author: string;
	reviewer: string;
	conclusion?: 'failure' | 'success';
}

/**
 * A canned GitHub delivery of one kind, shaped as GitHub sends it (cut down to what Fleetyard reads),
 * for Send a sample event: its `X-GitHub-Event` and its JSON body.
 */
export function githubSample(kind: string, cast: SampleCast): { event: string; payload: Record<string, unknown> } | undefined {
	const repository = { full_name: cast.repo };
	const number = 41;
	const pull_request = {
		number,
		title: 'feat: shareable album links',
		draft: false,
		html_url: `https://github.com/${cast.repo}/pull/${number}`,
		user: { login: cast.author },
		base: { ref: 'main' },
		head: { ref: 'share-links' }
	};
	switch (kind) {
		case 'github.pull_request.opened':
			return { event: 'pull_request', payload: { action: 'opened', pull_request, repository, sender: { login: cast.author } } };
		case 'github.pull_request.review_requested':
			return { event: 'pull_request', payload: { action: 'review_requested', pull_request, requested_reviewer: { login: cast.reviewer }, repository, sender: { login: cast.author } } };
		case 'github.pull_request.closed':
			return { event: 'pull_request', payload: { action: 'closed', pull_request: { ...pull_request, merged: true }, repository, sender: { login: cast.reviewer } } };
		case 'github.workflow_run.completed':
			return {
				event: 'workflow_run',
				payload: {
					action: 'completed',
					workflow_run: {
						name: 'CI',
						conclusion: cast.conclusion ?? 'failure',
						head_branch: 'share-links',
						html_url: `https://github.com/${cast.repo}/actions/runs/9182736450`,
						actor: { login: cast.author },
						pull_requests: [{ number }]
					},
					repository,
					sender: { login: cast.author }
				}
			};
		case 'github.release.published':
			return {
				event: 'release',
				payload: {
					action: 'published',
					release: { tag_name: 'v2.4.0', name: 'Release 2.4', html_url: `https://github.com/${cast.repo}/releases/tag/v2.4.0`, author: { login: cast.reviewer } },
					repository,
					sender: { login: cast.reviewer }
				}
			};
		case 'github.ping':
			return { event: 'ping', payload: { zen: 'Keep it logically awesome.', hook_id: 1, repository, sender: { login: cast.author } } };
	}
	return undefined;
}
