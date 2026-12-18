import { open, readdir, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { AllowanceWindow, HeadroomProvider, HeadroomProviderWindow } from '../../types';

/**
 * Provider headroom: the allowance and per-provider quotas quota-axi reports,
 * and who on this machine is using Claude, from the token counts in local
 * Claude Code transcripts.
 *
 * Only these transcript fields are read: `timestamp`, `cwd`, `gitBranch` and
 * `message.usage`. Message text is never parsed or kept.
 */

// ------------------------------------------------------------------ attribution

export interface AttributionContext {
	firstmateDir: string;
	homeDir: string;
	/** no-mistakes worktrees (~/.no-mistakes/worktrees). */
	nmWorktreesDir: string | null;
	/** no-mistakes run id → task id. */
	runTask: (runId: string) => string | null;
	/** Known task ids (from the fleet ledger and the snapshot). */
	isTask: (id: string) => boolean;
}

/** Who a session belongs to: firstmate | other | task:<id> | review:<id>. */
export type Who = string;

const inside = (p: string, dir: string | null) =>
	!!dir && (p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));

/**
 * Attribute one session by where it ran and the branch it was on. A worker's
 * branch is `fm/<task>`; a validation run's agents run in the no-mistakes
 * worktree named after the run id. Returns null when it cannot tell yet
 * (a worker session before it checks out its branch).
 */
export function attribute(
	cwd: string | null,
	branch: string | null,
	ctx: AttributionContext
): Who | null {
	if (cwd && inside(cwd, ctx.nmWorktreesDir)) {
		const rest = path.relative(ctx.nmWorktreesDir!, cwd).split(path.sep);
		const run = rest.find((s) => /^[0-9A-Z]{26}$/.test(s));
		const task = run ? ctx.runTask(run) : null;
		return task ? `review:${task}` : 'other';
	}
	const b = branch?.startsWith('fm/') ? branch.slice(3) : null;
	if (b && ctx.isTask(b)) return `task:${b}`;
	if (cwd && (inside(cwd, ctx.firstmateDir) || inside(cwd, ctx.homeDir))) return 'firstmate';
	if (!cwd) return null;
	return branch === 'HEAD' || branch === null ? null : 'other';
}

/** Rough relative cost of one response: writing counts more than re-reading. */
export function weight(u: Record<string, unknown>): number {
	const n = (k: string) => (typeof u[k] === 'number' ? (u[k] as number) : 0);
	return (
		n('input_tokens') +
		1.25 * n('cache_creation_input_tokens') +
		0.1 * n('cache_read_input_tokens') +
		5 * n('output_tokens')
	);
}

// ------------------------------------------------------------------ transcripts

/** Weighted use per minute: minute (epoch seconds / 60) → weight. */
type Minutes = Map<number, number>;

interface FileState {
	offset: number;
	/** The start of a line still being written, copied out of the read it came in. */
	partial: Buffer;
	/** The rest of a line too long to be one that matters is passed over. */
	skipping: boolean;
	mtime: number;
	who: Who | null;
	cwd: string | null;
	/** Use seen before the session could be attributed. */
	pending: Minutes;
}

/** What a poll reads a transcript through; fs/promises' `open` by default. */
export type OpenTranscript = (file: string) => Promise<Pick<FileHandle, 'read' | 'close'> | null>;

const WEEK = 7 * 86400;
/** The most of a transcript read when it is first seen: its last few MB hold the week that counts. */
const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** The most read across all transcripts in one poll, so catching up after a restart is spread out. */
const MAX_POLL_BYTES = 8 * 1024 * 1024;
/** Each read is at most this, into one buffer kept for every poll. */
export const READ_CHUNK_BYTES = 1024 * 1024;
/** A longer line is passed over: only huge tool output runs this long, and it carries no usage. */
const MAX_LINE_BYTES = 4 * 1024 * 1024;

const NL = 0x0a;
const USAGE = Buffer.from('"usage"');
const BRANCH = Buffer.from('"gitBranch"');

/** The [start, end) of each complete line in `buf` that holds one of `markers`, in order. */
function markedLines(buf: Buffer, markers: Buffer[]): [number, number][] {
	const starts = new Set<number>();
	const lines: [number, number][] = [];
	for (const m of markers) {
		let i = buf.indexOf(m);
		while (i !== -1) {
			const s = buf.lastIndexOf(NL, i) + 1;
			const e = buf.indexOf(NL, i);
			if (e === -1) break;
			if (!starts.has(s)) {
				starts.add(s);
				lines.push([s, e]);
			}
			i = buf.indexOf(m, e);
		}
	}
	return lines.sort((a, b) => a[0] - b[0]);
}

function addMinutes(into: Minutes, from: Minutes) {
	for (const [m, w] of from) into.set(m, (into.get(m) ?? 0) + w);
}

/**
 * Incremental reader of transcript token counts: each poll reads only what was
 * appended since the last one, in small reads and bounded per poll, and keeps a
 * week of use summed per consumer and minute (never the rows themselves).
 */
export class TranscriptUsage {
	private files = new Map<string, FileState>();
	private use = new Map<Who, Minutes>();
	private buf: Buffer | null = null;

	constructor(
		private root: string,
		private ctx: () => AttributionContext,
		private openFile: OpenTranscript = (file) => open(file, 'r').catch(() => null)
	) {}

	async poll(now: number): Promise<void> {
		let budget = MAX_POLL_BYTES;
		let dirs: string[];
		try {
			dirs = await readdir(this.root);
		} catch {
			return;
		}
		const ctx = this.ctx();
		const seen = new Set<string>();
		scan: for (const d of dirs) {
			let names: string[];
			try {
				names = (await readdir(path.join(this.root, d))).filter((n) => n.endsWith('.jsonl'));
			} catch {
				continue;
			}
			for (const n of names) {
				if (budget <= 0) break scan;
				const file = path.join(this.root, d, n);
				const st = await stat(file).catch(() => null);
				if (!st?.isFile() || st.mtimeMs / 1000 < now - WEEK) continue;
				seen.add(file);
				budget -= await this.read(file, st.size, st.mtimeMs / 1000, ctx, budget);
			}
		}
		this.prune(now, budget > 0 ? seen : null);
	}

	/**
	 * Forget use older than a week, and transcripts untouched for a week or gone
	 * (`seen` holds every live one when the poll looked at them all). A forgotten
	 * session's unattributed use stays counted as other use.
	 */
	private prune(now: number, seen: Set<string> | null) {
		const oldest = Math.ceil((now - WEEK) / 60);
		const trim = (m: Minutes) => {
			for (const k of m.keys()) if (k < oldest) m.delete(k);
		};
		for (const [file, f] of this.files) {
			if (f.mtime < now - WEEK || (seen && !seen.has(file))) {
				this.files.delete(file);
				if (!f.who && f.pending.size) this.add('other', f.pending);
			} else trim(f.pending);
		}
		for (const [who, m] of this.use) {
			trim(m);
			if (!m.size) this.use.delete(who);
		}
	}

	private async read(
		file: string,
		size: number,
		mtime: number,
		ctx: AttributionContext,
		budget: number
	): Promise<number> {
		let f = this.files.get(file);
		if (!f || size < f.offset) {
			const offset = Math.max(0, size - MAX_FILE_BYTES);
			f = {
				offset,
				partial: Buffer.alloc(0),
				// Starting mid-file, the first line is the end of one already passed.
				skipping: offset > 0,
				mtime,
				who: null,
				cwd: null,
				pending: new Map()
			};
			this.files.set(file, f);
		}
		f.mtime = mtime;
		const want = Math.min(size - f.offset, budget);
		if (want <= 0) return 0;
		const fh = await this.openFile(file);
		if (!fh) return 0;
		const buf = (this.buf ??= Buffer.alloc(READ_CHUNK_BYTES));
		let done = 0;
		try {
			while (done < want) {
				const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, want - done), f.offset);
				if (bytesRead <= 0) break;
				f.offset += bytesRead;
				done += bytesRead;
				this.chunk(f, buf.subarray(0, bytesRead), ctx);
			}
		} finally {
			await fh.close();
		}
		return done;
	}

	/** Take the marked whole lines out of one read; keep (a copy of) the line it ends inside. */
	private chunk(f: FileState, data: Buffer, ctx: AttributionContext) {
		let start = 0;
		if (f.skipping || f.partial.length) {
			const nl = data.indexOf(NL);
			if (nl === -1) {
				this.hold(f, data);
				return;
			}
			if (!f.skipping) {
				const line = Buffer.concat([f.partial, data.subarray(0, nl)]);
				if (line.includes(USAGE) || line.includes(BRANCH)) this.line(f, line.toString('utf8'), ctx);
			}
			f.partial = Buffer.alloc(0);
			f.skipping = false;
			start = nl + 1;
		}
		const end = data.lastIndexOf(NL) + 1;
		if (end > start) {
			const body = data.subarray(start, end);
			// Once a session belongs to a task, only its usage lines matter.
			const markers = f.who?.startsWith('task:') ? [USAGE] : [USAGE, BRANCH];
			for (const [s, e] of markedLines(body, markers))
				this.line(f, body.toString('utf8', s, e), ctx);
		}
		this.hold(f, data.subarray(Math.max(start, end)));
	}

	/** Keep the start of an unfinished line, copied so the shared read buffer can be reused. */
	private hold(f: FileState, rest: Buffer) {
		if (f.skipping || !rest.length) return;
		if (f.partial.length + rest.length > MAX_LINE_BYTES) {
			f.partial = Buffer.alloc(0);
			f.skipping = true;
			return;
		}
		f.partial = Buffer.concat([f.partial, rest]);
	}

	private line(f: FileState, l: string, ctx: AttributionContext) {
		let r: Record<string, unknown>;
		try {
			r = JSON.parse(l);
		} catch {
			return;
		}
		if (typeof r.cwd === 'string') f.cwd = r.cwd;
		const branch = typeof r.gitBranch === 'string' ? r.gitBranch : null;
		if (!f.who || f.who === 'other' || f.who === 'firstmate') {
			const who = attribute(f.cwd, branch, ctx);
			if (who && who !== f.who && (who.startsWith('task:') || !f.who)) {
				f.who = who;
				if (f.pending.size) {
					this.add(who, f.pending);
					f.pending = new Map();
				}
			}
		}
		const msg = r.message as Record<string, unknown> | undefined;
		const usage = msg && typeof msg === 'object' ? (msg.usage as Record<string, unknown>) : null;
		const ts = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) / 1000 : NaN;
		if (!usage || typeof usage !== 'object' || !Number.isFinite(ts)) return;
		const one: Minutes = new Map([[Math.floor(ts / 60), weight(usage)]]);
		if (f.who) this.add(f.who, one);
		else addMinutes(f.pending, one);
	}

	private add(who: Who, from: Minutes) {
		let m = this.use.get(who);
		if (!m) this.use.set(who, (m = new Map()));
		addMinutes(m, from);
	}

	/** Use of sessions never attributed counts as other use. */
	private settled(): Map<Who, Minutes> {
		const out = new Map(this.use);
		const loose: Minutes = new Map();
		for (const f of this.files.values()) if (!f.who) addMinutes(loose, f.pending);
		if (loose.size) {
			addMinutes(loose, out.get('other') ?? new Map());
			out.set('other', loose);
		}
		return out;
	}

	/**
	 * Weighted use per consumer over the last 5 hours and 7 days, and per hour for a day.
	 * Use counts at the start of the minute it fell in.
	 */
	totals(now: number): { who: Who; fiveHour: number; week: number }[] {
		const out: { who: Who; fiveHour: number; week: number }[] = [];
		for (const [who, minutes] of this.settled()) {
			let fiveHour = 0;
			let week = 0;
			for (const [m, w] of minutes) {
				const ts = m * 60;
				if (ts < now - WEEK) continue;
				week += w;
				if (ts >= now - 5 * 3600) fiveHour += w;
			}
			if (week > 0) out.push({ who, fiveHour, week });
		}
		return out;
	}

	/** Weighted use per hour over the last 24 hours, oldest first. */
	hourly(now: number): number[] {
		const h = Array<number>(24).fill(0);
		for (const minutes of this.settled().values())
			for (const [m, w] of minutes) {
				const i = Math.floor((now - m * 60) / 3600);
				if (i >= 0 && i < 24) h[23 - i] += w;
			}
		return h;
	}
}

// ------------------------------------------------------------------ allowance

export type Allowance =
	| {
			state: 'ok';
			windows: Omit<AllowanceWindow, 'runsOutAt' | 'atRisk'>[];
			runwayShort: Set<string>;
	  }
	| { state: 'connect'; command: string }
	| { state: 'unavailable'; reason: string };

export const CONNECT_COMMAND = 'quota-axi --allow-keychain-prompt';

const PLAIN: [RegExp, string][] = [
	[/five|5.?h|session/i, 'This session'],
	[/opus/i, 'This week, Opus'],
	[/sonnet/i, 'This week, Sonnet'],
	[/seven|7.?d|week/i, 'This week']
];

function plainLabel(id: string, label: string | null): string {
	const s = `${id} ${label ?? ''}`;
	for (const [re, l] of PLAIN) if (re.test(s)) return l;
	return label ? label.charAt(0).toUpperCase() + label.slice(1) : id;
}

/** Parse the `claude` provider's allowance out of `quota-axi --json` output. */
export function parseAllowance(json: string): Allowance {
	let doc: Record<string, unknown>;
	try {
		doc = JSON.parse(json);
	} catch {
		return {
			state: 'unavailable',
			reason: 'quota-axi printed something Wheelhouse could not read.'
		};
	}
	const providers = Array.isArray(doc.providers)
		? (doc.providers as Record<string, unknown>[])
		: [];
	const p = providers.find((x) => x.provider === 'claude');
	if (!p || p.notSetUp)
		return { state: 'unavailable', reason: 'quota-axi has no Claude account set up.' };
	const st = (p.state ?? {}) as Record<string, unknown>;
	if (st.status === 'auth_required' && st.error === 'keychain_prompt_required')
		return { state: 'connect', command: CONNECT_COMMAND };
	const raw = Array.isArray(p.windows) ? (p.windows as Record<string, unknown>[]) : [];
	const windows = raw
		.filter((w) => typeof w.id === 'string' && typeof w.percentRemaining === 'number')
		.map((w) => ({
			id: w.id as string,
			label: plainLabel(w.id as string, typeof w.label === 'string' ? w.label : null),
			percentLeft: Math.max(0, Math.min(100, Math.round(w.percentRemaining as number))),
			resetsAt: typeof w.resetsAt === 'string' ? w.resetsAt : null
		}));
	if (!windows.length) {
		return {
			state: 'unavailable',
			reason:
				typeof st.error === 'string'
					? `quota-axi could not read Claude’s limits (${st.error}).`
					: 'quota-axi reported no Claude limits.'
		};
	}
	// quota-axi's own runway projection, when it gives one.
	const runwayShort = new Set<string>();
	const sem = (p.quotaSemantics ?? {}) as Record<string, unknown>;
	for (const a of Array.isArray(sem.effectiveAvailability)
		? (sem.effectiveAvailability as Record<string, unknown>[])
		: []) {
		const rw = (a.runway ?? {}) as Record<string, unknown>;
		const status = typeof rw.status === 'string' ? rw.status : null;
		if (status && status !== 'through_reset' && status !== 'unknown') {
			for (const id of Array.isArray(a.limitingWindowIds) ? (a.limitingWindowIds as string[]) : [])
				runwayShort.add(id);
		}
	}
	return { state: 'ok', windows, runwayShort };
}

const PROVIDER_LABELS: Record<string, string> = {
	claude: 'Claude subscription',
	'claude-api': 'Claude API',
	codex: 'Codex',
	cursor: 'Cursor',
	copilot: 'GitHub Copilot',
	grok: 'Grok',
	kimi: 'Kimi',
	zai: 'Z.ai',
	agy: 'Antigravity',
	alibaba: 'Alibaba',
	'opencode-go': 'OpenCode Go',
	commandcode: 'Command Code',
	minimax: 'MiniMax',
	mimo: 'MiMo',
	deepseek: 'DeepSeek',
	openrouter: 'OpenRouter',
	elevenlabs: 'ElevenLabs',
	devin: 'Devin',
	muse: 'Muse'
};

export interface ProviderStatusRecord {
	provider: string;
	out_until: string | null;
	reason: string | null;
	spend_today_usd: number | null;
	cap_usd: number | null;
	estimate_remaining_percent: number | null;
}

const record = (value: unknown): Record<string, unknown> =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
const finite = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Validates the shared Firstmate status-file shape, discarding malformed entries. */
export function parseProviderStatus(value: unknown): ProviderStatusRecord[] {
	const providers = record(value).providers;
	if (!Array.isArray(providers)) return [];
	return providers.flatMap((entry) => {
		const p = record(entry);
		if (typeof p.provider !== 'string' || !p.provider) return [];
		return [
			{
				provider: p.provider,
				out_until: text(p.out_until),
				reason: text(p.reason),
				spend_today_usd: finite(p.spend_today_usd),
				cap_usd: finite(p.cap_usd),
				estimate_remaining_percent: finite(p.estimate_remaining_percent)
			}
		];
	});
}

function providerWindow(value: unknown): HeadroomProviderWindow | null {
	const w = record(value);
	if (typeof w.id !== 'string') return null;
	return {
		id: w.id,
		label: text(w.label),
		percentRemaining: finite(w.percentRemaining),
		resetsAt: text(w.resetsAt),
		resetText: text(w.resetText),
		spentUsd: finite(w.spentUsd),
		limitUsd: finite(w.limitUsd)
	};
}

function quotaProvider(
	value: unknown,
	status: ProviderStatusRecord | undefined
): HeadroomProvider | null {
	const p = record(value);
	if (typeof p.provider !== 'string') return null;
	const state = record(p.state);
	const rawCredits = p.credits === undefined ? null : record(p.credits);
	const windows = Array.isArray(p.windows)
		? p.windows.map(providerWindow).filter((w) => w !== null)
		: [];
	return {
		provider: p.provider,
		label: PROVIDER_LABELS[p.provider] ?? p.provider,
		state: text(state.status),
		reason: text(state.error),
		notSetUp: p.notSetUp === true,
		stale: state.stale === true,
		windows,
		credits: rawCredits
			? {
					remaining: finite(rawCredits.remaining),
					unit: text(rawCredits.unit),
					unlimited: rawCredits.unlimited === true
				}
			: null,
		outUntil: status?.out_until ?? null,
		statusReason: status?.reason ?? null,
		spendTodayUsd: status?.spend_today_usd ?? null,
		capUsd: status?.cap_usd ?? null,
		estimateRemainingPercent:
			status?.estimate_remaining_percent === null || status === undefined
				? null
				: Math.max(0, Math.min(100, status.estimate_remaining_percent))
	};
}

/** Every provider in quota-axi's JSON report, plus status-only providers such as Claude API. */
export function parseProviderHeadroom(
	json: string,
	statuses: ProviderStatusRecord[] = []
): HeadroomProvider[] {
	let doc: Record<string, unknown>;
	try {
		doc = record(JSON.parse(json));
	} catch {
		doc = {};
	}
	const rawProviders = Array.isArray(doc.providers) ? doc.providers : [];
	const statusByProvider = new Map(statuses.map((s) => [s.provider, s]));
	const providers: HeadroomProvider[] = [];
	for (const raw of rawProviders) {
		const provider = quotaProvider(raw, statusByProvider.get(text(record(raw).provider) ?? ''));
		if (provider) {
			providers.push(provider);
			statusByProvider.delete(provider.provider);
		}
	}
	for (const status of statusByProvider.values()) {
		const provider = quotaProvider({ provider: status.provider }, status);
		if (provider) providers.push(provider);
	}
	return providers;
}

/**
 * When a window runs out at the recent pace: the slope of what is left across
 * the readings of the last hour. Null when it lasts until it resets, or when
 * there is not enough to go on (under 10 minutes of readings).
 */
export function runsOutAt(
	samples: { at: number; percentLeft: number }[],
	resetsAt: number | null,
	now: number
): number | null {
	const recent = samples.filter((s) => s.at >= now - 3600).sort((a, b) => a.at - b.at);
	if (recent.length < 2) return null;
	const first = recent[0];
	const last = recent[recent.length - 1];
	const span = last.at - first.at;
	if (span < 600) return null;
	const perSecond = (first.percentLeft - last.percentLeft) / span;
	if (perSecond <= 0) return null;
	const at = last.at + last.percentLeft / perSecond;
	return resetsAt !== null && at >= resetsAt ? null : at;
}
