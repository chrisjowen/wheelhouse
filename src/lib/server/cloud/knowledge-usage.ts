import { appendFile, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
	summariseUsage,
	USAGE_WINDOW_DAYS,
	type KnowledgeUsage,
	type KnowledgeUsageEvent
} from '../../knowledge';
import { writeAtomic } from './settings';

/**
 * How much Firstmate and its crews use their teams' knowledge, counted on this ship.
 * Each `wheelhouse knowledge mcp <team>` bridge (knowledge-bridge.ts) appends one line
 * to the cloud directory's `knowledge-usage.jsonl` for each tool call it passes on:
 * which kind of call, for which team, and whether it found or filed anything. Never
 * what was asked or what came back. Fleet → Knowledge reads the last week of it.
 *
 * Bridges run in many Claude Code sessions at once, so each line is one small append
 * (atomic on a local file system). Lines older than a month are dropped when the file
 * grows past MAX_BYTES.
 */

export const usageFile = (dir: string) => path.join(dir, 'knowledge-usage.jsonl');
const MAX_BYTES = 512 * 1024;
const KEEP_DAYS = 30;
const DAY = 86_400_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const SEARCH = new Set(['docket_search', 'docket_ask']);
const READ = new Set(['docket_get', 'docket_ontology', 'docket_list', 'docket_ontology_proposals']);
const FILE = new Set([
	'docket_remember',
	'docket_update_notes',
	'docket_add_evidence',
	'docket_supersede',
	'docket_retire'
]);

/** A search answer's matches, from its structured content or the JSON in its text. */
function matchCount(result: Obj): number | null {
	const from = (v: unknown): number | null =>
		isObj(v) && Array.isArray(v.matches) ? v.matches.length : null;
	const structured = from(result.structuredContent);
	if (structured !== null) return structured;
	const content = Array.isArray(result.content) ? result.content : [];
	for (const c of content) {
		if (!isObj(c) || c.type !== 'text' || typeof c.text !== 'string') continue;
		try {
			const n = from(JSON.parse(c.text));
			if (n !== null) return n;
		} catch {
			/* prose, not JSON */
		}
	}
	return null;
}

/**
 * The usage line for one message the bridge passed on and its answers, or null when it
 * was not a tool call it counts (initialize, tools/list, a notification, another tool).
 */
export function classifyCall(
	team: string,
	message: Obj,
	answers: Obj[],
	at: Date
): KnowledgeUsageEvent | null {
	if (message.method !== 'tools/call' || !isObj(message.params)) return null;
	const name = message.params.name;
	if (typeof name !== 'string') return null;
	const kind = SEARCH.has(name)
		? 'search'
		: READ.has(name)
			? 'read'
			: FILE.has(name)
				? 'file'
				: null;
	if (!kind) return null;
	const answer = answers.find((a) => a.id === message.id);
	const result = isObj(answer?.result) ? answer.result : null;
	const base = { at: at.toISOString(), team, kind } as const;
	if (!result || result.isError === true) return { ...base, outcome: 'error' };
	if (kind === 'file') return { ...base, outcome: 'filed' };
	if (kind === 'read') return { ...base, outcome: 'ok' };
	const n = matchCount(result);
	// A search whose answer this cannot read counts as found: it answered without an error.
	return { ...base, outcome: n === 0 ? 'miss' : 'hit' };
}

export async function appendUsage(dir: string, e: KnowledgeUsageEvent): Promise<void> {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await appendFile(usageFile(dir), JSON.stringify(e) + '\n', { mode: 0o600 });
}

function parseLine(line: string): KnowledgeUsageEvent | null {
	try {
		const v: unknown = JSON.parse(line);
		if (
			isObj(v) &&
			typeof v.at === 'string' &&
			typeof v.team === 'string' &&
			(v.kind === 'search' || v.kind === 'read' || v.kind === 'file') &&
			['hit', 'miss', 'ok', 'filed', 'error'].includes(v.outcome as string)
		)
			return v as unknown as KnowledgeUsageEvent;
	} catch {
		/* a torn line */
	}
	return null;
}

export async function readUsageEvents(dir: string): Promise<KnowledgeUsageEvent[]> {
	let text: string;
	try {
		text = await readFile(usageFile(dir), 'utf8');
	} catch {
		return [];
	}
	return text
		.split('\n')
		.map(parseLine)
		.filter((e): e is KnowledgeUsageEvent => !!e);
}

/** Keeps the file small: past MAX_BYTES, only the last month's lines stay. */
export async function pruneUsage(dir: string, now = new Date()): Promise<void> {
	const size = await stat(usageFile(dir)).then(
		(s) => s.size,
		() => 0
	);
	if (size <= MAX_BYTES) return;
	const from = now.getTime() - KEEP_DAYS * DAY;
	const kept = (await readUsageEvents(dir)).filter((e) => Date.parse(e.at) >= from);
	await writeAtomic(usageFile(dir), kept.map((e) => JSON.stringify(e) + '\n').join(''));
}

/** The last week's counts. */
export async function readUsage(dir: string, now = new Date()): Promise<KnowledgeUsage> {
	await pruneUsage(dir, now).catch(() => {});
	return summariseUsage(
		await readUsageEvents(dir),
		new Date(now.getTime() - USAGE_WINDOW_DAYS * DAY)
	);
}
