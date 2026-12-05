import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
	DEFAULT_HABITS,
	emptyKnowledgePrefs,
	type KnowledgeHabits,
	type KnowledgePrefs
} from '../../knowledge';
import { writeAtomic } from './settings';

/**
 * The captain's choices for team knowledge on this ship (lib/knowledge.ts KnowledgePrefs),
 * in the cloud directory's `knowledge-prefs.json`: which team this ship works for, what
 * Wheelhouse tells its agents to do with it, the projects it learns from and when a first
 * survey was asked. Nothing secret, and nothing the gateway enforces: it decides what
 * crews may do there.
 */

export const PREFS_SCHEMA = 'wheelhouse-knowledge-prefs.v1';
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** A project id as Firstmate's registry writes it. */
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MAX_SOURCES = 200;

export const prefsFile = (dir: string) => path.join(dir, 'knowledge-prefs.json');

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const iso = (v: unknown): string | null =>
	typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : null;

function habitsOf(v: unknown): KnowledgeHabits {
	const h = isObj(v) ? v : {};
	const flag = (k: keyof KnowledgeHabits) =>
		typeof h[k] === 'boolean' ? (h[k] as boolean) : DEFAULT_HABITS[k];
	return { search: flag('search'), file: flag('file'), report: flag('report') };
}

function sourcesOf(v: unknown): string[] | null {
	if (!Array.isArray(v)) return null;
	return [...new Set(v.filter((s): s is string => typeof s === 'string' && PROJECT.test(s)))].slice(
		0,
		MAX_SOURCES
	);
}

/** What the file holds, checked field by field: anything unreadable falls back to its default. */
export function parsePrefs(raw: unknown): KnowledgePrefs {
	if (!isObj(raw) || raw.schema !== PREFS_SCHEMA) return emptyKnowledgePrefs();
	return {
		worksFor: typeof raw.worksFor === 'string' && SLUG.test(raw.worksFor) ? raw.worksFor : null,
		habits: habitsOf(raw.habits),
		habitsAt: iso(raw.habitsAt),
		sources: sourcesOf(raw.sources),
		surveyedAt: iso(raw.surveyedAt)
	};
}

export async function readPrefs(dir: string): Promise<KnowledgePrefs> {
	try {
		return parsePrefs(JSON.parse(await readFile(prefsFile(dir), 'utf8')));
	} catch {
		return emptyKnowledgePrefs();
	}
}

/** A change the Knowledge pages ask for; each field is checked, and one that does not check refuses the change. */
export type PrefsChange =
	| { ok: true; apply: (p: KnowledgePrefs, now: Date) => KnowledgePrefs }
	| { ok: false; error: string };

/**
 * `{ worksFor }`, `{ habits }`, `{ sources }` or `{ surveyed: true }`, as the setup page
 * sends them; several in one request apply together.
 */
export function parseChange(body: unknown): PrefsChange {
	if (!isObj(body)) return { ok: false, error: 'Send a JSON object.' };
	const steps: ((p: KnowledgePrefs, now: Date) => KnowledgePrefs)[] = [];
	if ('worksFor' in body) {
		const w = body.worksFor;
		if (typeof w !== 'string' || !SLUG.test(w)) return { ok: false, error: 'No such team.' };
		steps.push((p) => ({ ...p, worksFor: w }));
	}
	if ('habits' in body) {
		const h = body.habits;
		if (
			!isObj(h) ||
			!(['search', 'file', 'report'] as const).every((k) => typeof h[k] === 'boolean')
		)
			return { ok: false, error: 'Habits are search, file and report, each true or false.' };
		steps.push((p, now) => ({ ...p, habits: habitsOf(h), habitsAt: now.toISOString() }));
	}
	if ('sources' in body) {
		const s = body.sources;
		if (
			!Array.isArray(s) ||
			s.length > MAX_SOURCES ||
			!s.every((x) => typeof x === 'string' && PROJECT.test(x))
		)
			return { ok: false, error: 'Sources are project ids.' };
		steps.push((p) => ({ ...p, sources: sourcesOf(s) }));
	}
	if ('surveyed' in body) {
		if (body.surveyed !== true) return { ok: false, error: 'surveyed is only ever true.' };
		steps.push((p, now) => ({ ...p, surveyedAt: now.toISOString() }));
	}
	if (!steps.length) return { ok: false, error: 'Nothing to change.' };
	return { ok: true, apply: (p, now) => steps.reduce((acc, step) => step(acc, now), p) };
}

export async function writePrefs(dir: string, prefs: KnowledgePrefs): Promise<void> {
	await writeAtomic(
		prefsFile(dir),
		JSON.stringify({ schema: PREFS_SCHEMA, ...prefs }, null, 2) + '\n'
	);
}

/** Read, change and write back; the new prefs. */
export async function changePrefs(
	dir: string,
	apply: (p: KnowledgePrefs, now: Date) => KnowledgePrefs,
	now = new Date()
): Promise<KnowledgePrefs> {
	const next = apply(await readPrefs(dir), now);
	await writePrefs(dir, next);
	return next;
}
