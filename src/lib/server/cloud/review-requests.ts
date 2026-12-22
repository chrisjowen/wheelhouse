import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FleetsResult } from '../../fleets';
import {
	applyNote,
	applyRequestId,
	clientIdFor,
	firstPassNote,
	firstPassRequestId,
	isRequestId,
	isVerdict,
	LIMITS,
	parseNote,
	type FirstPassDraft,
	type MateAsk,
	type RequestCounts,
	type RequestGithub,
	type RequestLists,
	type RequestNote,
	type RequestVerdict,
	type ReviewRequest
} from '../../reviewrequests';

/**
 * The fleet review loop on this computer (lib/reviewrequests.ts; Fleetyard's
 * `…/review-requests`). Fleetyard keeps the requests; this keeps what never leaves here:
 *
 * - **Drafts.** The reviewer's first mate's first pass on a request it accepted
 *   (`wheelhouse fleet first-pass`), for the reviewer to edit before they send their verdict.
 *   Fleetyard hears only that it happened and how many notes it made.
 * - **Asks.** What Wheelhouse asked of this computer's first mate about a request: a first
 *   pass on a request accepted here, or applying a verdict on one of the captain's PRs. An
 *   agent's answer is taken only for an ask made here, once.
 *
 * Kept in `<config>/cloud/comms/review-requests.json`, beside the comms logs.
 */

export const REVIEW_LOOP_SCHEMA = 'wheelhouse-review-requests.v1';
const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** Drafts and asks kept, at most: the oldest answered ones go first. */
const MAX_KEPT = 200;

export type SendNote = (
	requestId: string,
	text: string
) => Promise<{ ok: boolean; error?: string }>;

export interface ReviewRequestsDeps {
	call: <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<FleetsResult<T>>;
	now?: () => number;
}

type Refusal = { ok: false; status: number; message: string; code?: string | null };
export type Got<T> = ({ ok: true } & T) | Refusal;
type Answer = { request: ReviewRequest; replay: boolean; github: RequestGithub | null };

interface Kept {
	schema: typeof REVIEW_LOOP_SCHEMA;
	drafts: FirstPassDraft[];
	asks: MateAsk[];
}

const empty = (): Kept => ({ schema: REVIEW_LOOP_SCHEMA, drafts: [], asks: [] });
const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const whole = (v: unknown): v is number =>
	typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function draftOf(v: unknown): FirstPassDraft | null {
	if (!isObj(v) || !isRequestId(v.request)) return null;
	if (typeof v.fleet !== 'string' || !SLUG.test(v.fleet)) return null;
	return {
		request: v.request,
		fleet: v.fleet,
		verdict: isVerdict(v.verdict) ? v.verdict : null,
		summary: typeof v.summary === 'string' ? v.summary.slice(0, LIMITS.summary) : '',
		notes: Array.isArray(v.notes)
			? v.notes
					.slice(0, LIMITS.notes)
					.map(parseNote)
					.filter((n): n is RequestNote => !!n)
			: [],
		at: whole(v.at) ? v.at : 0
	};
}

function askOf(v: unknown): MateAsk | null {
	if (!isObj(v) || !isRequestId(v.request)) return null;
	if (typeof v.fleet !== 'string' || !SLUG.test(v.fleet)) return null;
	if (v.kind !== 'first_pass' && v.kind !== 'apply') return null;
	return {
		request: v.request,
		fleet: v.fleet,
		kind: v.kind,
		task: typeof v.task === 'string' ? v.task.slice(0, 128) : null,
		at: whole(v.at) ? v.at : 0,
		answered: whole(v.answered) ? v.answered : null
	};
}

/** The kept file, checked: anything it cannot read is left out. */
export function parseKept(v: unknown): Kept {
	if (!isObj(v) || v.schema !== REVIEW_LOOP_SCHEMA) return empty();
	return {
		schema: REVIEW_LOOP_SCHEMA,
		drafts: Array.isArray(v.drafts)
			? v.drafts.map(draftOf).filter((d): d is FirstPassDraft => !!d)
			: [],
		asks: Array.isArray(v.asks) ? v.asks.map(askOf).filter((a): a is MateAsk => !!a) : []
	};
}

const enc = encodeURIComponent;
const base = (fleet: string) => `/v1/fleets/${enc(fleet)}/review-requests`;

export class ReviewRequests {
	private kept: Kept | null = null;
	private writing: Promise<void> = Promise.resolve();
	private now: () => number;

	constructor(
		private file: string,
		private deps: ReviewRequestsDeps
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

	private trim(kept: Kept) {
		while (kept.asks.length > MAX_KEPT) {
			const i = kept.asks.findIndex((a) => a.answered !== null);
			kept.asks.splice(i < 0 ? 0 : i, 1);
		}
		while (kept.drafts.length > MAX_KEPT) kept.drafts.shift();
	}

	/** This computer's drafts and asks, for the pages. */
	async local(): Promise<{ drafts: FirstPassDraft[]; asks: MateAsk[] }> {
		const kept = await this.load();
		return { drafts: [...kept.drafts], asks: [...kept.asks] };
	}

	async draft(request: string): Promise<FirstPassDraft | null> {
		return (await this.load()).drafts.find((d) => d.request === request) ?? null;
	}

	private async keepAsk(a: MateAsk): Promise<MateAsk> {
		const kept = await this.load();
		const prior = kept.asks.find((x) => x.request === a.request && x.kind === a.kind);
		if (prior && prior.answered === null) return prior;
		kept.asks = [...kept.asks.filter((x) => x !== prior), a];
		this.trim(kept);
		await this.save();
		return a;
	}

	/** `GET …/review-requests`: the lists Fleetyard keeps for the captain in a fleet. */
	lists(fleet: string) {
		return this.deps.call<RequestLists>('GET', base(fleet));
	}

	one(fleet: string, id: string) {
		return this.deps.call<Answer>('GET', `${base(fleet)}/${enc(id)}`);
	}

	counts(fleet: string, days: number | 'all' = 30) {
		return this.deps.call<RequestCounts>('GET', `${base(fleet)}/counts?days=${days}`);
	}

	/** Asks a teammate, or anyone in the fleet, to review one of the captain's PRs. */
	ask(
		fleet: string,
		input: {
			pr: Record<string, unknown>;
			to: { person: string } | { anyone: true };
			note: string | null;
			clientId: string;
		}
	) {
		return this.deps.call<Answer>('POST', base(fleet), {
			clientId: input.clientId,
			pr: input.pr,
			to: input.to,
			...(input.note ? { note: input.note } : {})
		});
	}

	private act(fleet: string, id: string, action: string, body: unknown = {}) {
		return this.deps.call<Answer>('POST', `${base(fleet)}/${enc(id)}/${action}`, body);
	}

	/**
	 * Accepts a request and sends this computer's first mate to make its first pass. Accepted
	 * but the note not delivered still answers with the request, saying so: the reviewer can
	 * write their verdict themselves.
	 */
	async accept(
		fleet: string,
		id: string,
		note: SendNote | null
	): Promise<Got<Answer & { noted: boolean; noteError: string | null }>> {
		const got = await this.act(fleet, id, 'accept');
		if (!got.ok) return got;
		if (!note)
			return {
				ok: true,
				...got.value,
				noted: false,
				noteError: 'Messages to Firstmate are off, so it can’t make a first pass.'
			};
		return { ok: true, ...got.value, ...(await this.sendFirstPass(got.value.request, note)) };
	}

	/** Sends (or sends again: Messenger sends one note per request) the first-pass note. */
	async sendFirstPass(
		r: ReviewRequest,
		note: SendNote
	): Promise<{ noted: boolean; noteError: string | null }> {
		await this.keepAsk({
			request: r.id,
			fleet: r.fleet.slug,
			kind: 'first_pass',
			task: null,
			at: this.now(),
			answered: null
		});
		const sent = await note(firstPassRequestId(r.id), firstPassNote(r));
		return sent.ok
			? { noted: true, noteError: null }
			: { noted: false, noteError: sent.error ?? 'Firstmate didn’t get the note.' };
	}

	async decline(fleet: string, id: string, reason: string | null): Promise<Got<Answer>> {
		const got = await this.act(fleet, id, 'decline', reason ? { reason } : {});
		return got.ok ? { ok: true, ...got.value } : got;
	}

	async close(
		fleet: string,
		id: string,
		reason: 'withdrawn' | 'merged' | 'pr_closed'
	): Promise<Got<Answer>> {
		const got = await this.act(fleet, id, 'close', { reason });
		return got.ok ? { ok: true, ...got.value } : got;
	}

	/**
	 * The first mate's first pass, from `wheelhouse fleet first-pass`: only for a request this
	 * computer asked it about. The draft is kept here; Fleetyard hears the count. A second first
	 * pass replaces the draft, and Fleetyard's `wrong_state` for it is not a failure. The ask is
	 * answered only once Fleetyard has heard, so the first mate can try again when it couldn't.
	 */
	async firstPass(
		id: string,
		input: { summary: string; verdict: RequestVerdict | null; notes: RequestNote[] }
	): Promise<Got<{ fleet: string; request: ReviewRequest | null; draft: FirstPassDraft }>> {
		const kept = await this.load();
		const ask = kept.asks.find((a) => a.request === id && a.kind === 'first_pass');
		if (!ask)
			return {
				ok: false,
				status: 409,
				code: 'not_asked',
				message:
					'The captain hasn’t accepted this review request here, so there is no first pass to make.'
			};
		const draft: FirstPassDraft = {
			request: id,
			fleet: ask.fleet,
			verdict: input.verdict,
			summary: input.summary,
			notes: input.notes,
			at: this.now()
		};
		kept.drafts = [...kept.drafts.filter((d) => d.request !== id), draft];
		this.trim(kept);
		await this.save();
		const got = await this.act(ask.fleet, id, 'first-pass', {
			notes: input.notes.length,
			clientId: clientIdFor('fp', id)
		});
		if (!got.ok && !(got.status === 409 && got.code === 'wrong_state')) return got;
		ask.answered = draft.at;
		await this.save();
		return { ok: true, fleet: ask.fleet, request: got.ok ? got.value.request : null, draft };
	}

	/** The reviewer's own edits to the draft, kept here until they send it. */
	async saveDraft(
		fleet: string,
		id: string,
		input: { summary: string; verdict: RequestVerdict | null; notes: RequestNote[] }
	): Promise<FirstPassDraft> {
		const kept = await this.load();
		const draft: FirstPassDraft = { request: id, fleet, ...input, at: this.now() };
		kept.drafts = [...kept.drafts.filter((d) => d.request !== id), draft];
		this.trim(kept);
		await this.save();
		return draft;
	}

	/** The reviewer's verdict: sent, the draft is done with. */
	async verdict(
		fleet: string,
		id: string,
		input: {
			verdict: RequestVerdict;
			summary: string;
			notes: RequestNote[];
			postToGithub: boolean;
		}
	): Promise<Got<Answer>> {
		const got = await this.act(fleet, id, 'verdict', {
			verdict: input.verdict,
			summary: input.summary,
			notes: input.notes,
			...(input.postToGithub ? { github: { post: true } } : {}),
			clientId: clientIdFor('verdict', id)
		});
		if (!got.ok) return got;
		const kept = await this.load();
		kept.drafts = kept.drafts.filter((d) => d.request !== id);
		await this.save();
		return { ok: true, ...got.value };
	}

	/**
	 * Sends the captain's first mate to apply a teammate's verdict on one of their PRs: the
	 * verdict as Fleetyard holds it (only the requester and the reviewer read it whole).
	 */
	async apply(
		fleet: string,
		id: string,
		task: string | null,
		note: SendNote | null
	): Promise<Got<{ request: ReviewRequest }>> {
		if (!note)
			return {
				ok: false,
				status: 503,
				message: 'Messages to Firstmate are off, so it can’t be asked.'
			};
		const got = await this.one(fleet, id);
		if (!got.ok) return got;
		const r = got.value.request;
		if (!r.yours || r.state !== 'verdict' || !r.verdict)
			return {
				ok: false,
				status: 409,
				message:
					r.state === 'applied'
						? 'This verdict is applied already.'
						: 'There is no verdict on this request to apply yet.'
			};
		await this.keepAsk({
			request: id,
			fleet,
			kind: 'apply',
			task,
			at: this.now(),
			answered: null
		});
		const sent = await note(applyRequestId(id), applyNote(r, task));
		if (!sent.ok)
			return {
				ok: false,
				status: 502,
				message: `Firstmate didn’t get the note: ${sent.error ?? 'try again'}.`
			};
		return { ok: true, request: r };
	}

	/**
	 * The verdict is dealt with: from the first mate (`wheelhouse fleet applied`, only for a
	 * verdict the captain sent it to apply here), or the captain's own "Mark as dealt with".
	 */
	async applied(
		id: string,
		input: { commit: string | null; note: string | null },
		from: { agent: true } | { agent: false; fleet: string }
	): Promise<Got<Answer & { fleet: string }>> {
		const kept = await this.load();
		const ask = kept.asks.find((a) => a.request === id && a.kind === 'apply');
		if (from.agent && (!ask || ask.answered !== null))
			return {
				ok: false,
				status: 409,
				code: 'not_asked',
				message:
					'The captain hasn’t asked you to apply this verdict, or it is marked applied already.'
			};
		const fleet = from.agent ? ask!.fleet : from.fleet;
		const got = await this.act(fleet, id, 'applied', {
			...(input.commit ? { commit: input.commit } : {}),
			...(input.note ? { note: input.note } : {}),
			clientId: clientIdFor('applied', id)
		});
		if (!got.ok) return got;
		if (ask) {
			ask.answered = this.now();
			await this.save();
		}
		return { ok: true, fleet, ...got.value };
	}
}
