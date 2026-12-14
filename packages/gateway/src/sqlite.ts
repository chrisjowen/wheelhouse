// SQLite through Node's own node:sqlite (Node 22.16 and later): the store `wheelhouse gateway start`
// uses by default, with nothing to install. The gateway speaks Postgres SQL (db.ts); this driver turns
// each statement into SQLite's dialect on its way in and each row back into what pg would have given.
// One process holds the file, as with PGlite, so it needs no advisory locks and no LISTEN/NOTIFY.

import crypto from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync as Database, StatementSync } from 'node:sqlite';
import type { Db } from './db.js';

/** Declared types that come back as something other than SQLite's own value: pg parses these. */
const BOOL = 'boolint';
const JSON_TYPE = 'jsontext';

/** Postgres column types, as SQLite types whose names still say what pg would return. */
function ddlTypes(sql: string): string {
	return sql
		.replace(/\bbigserial\s+primary\s+key/gi, 'integer primary key autoincrement')
		.replace(/\bjsonb?\b(?!_)/gi, JSON_TYPE)
		.replace(/\bboolean\b/gi, BOOL)
		.replace(/\buuid\b(?!\()/gi, 'uuidtext')
		.replace(/\btext\[\]/gi, JSON_TYPE);
}

/**
 * Integer casts of an expression in parentheses or a call, `(x)::int` and `count(*)::int`, as SQLite's
 * cast: a JSON value read as text, then cast, compares as the number Postgres makes of it.
 */
function integerCasts(sql: string): string {
	const cast = /\)::(?:int(?:eger)?|bigint)\b/i;
	for (let m = cast.exec(sql); m; m = cast.exec(sql)) {
		let depth = 0;
		let open = m.index;
		for (; open >= 0; open--) {
			if (sql[open] === ')') depth++;
			else if (sql[open] === '(' && --depth === 0) break;
		}
		let start = open;
		while (start > 0 && /[\w.]/.test(sql[start - 1]!)) start--;
		sql = `${sql.slice(0, start)}cast(${sql.slice(start, m.index + 1)} as integer)${sql.slice(m.index + m[0].length)}`;
	}
	return sql;
}

/** One Postgres statement in SQLite's dialect. */
export function toSqlite(sql: string): string {
	return integerCasts(
		sql
			// Parameters: $1 is ?1.
			.replace(/\$(\d+)/g, '?$1')
			// jsonb array || jsonb array: the two arrays as one.
			.replace(
				/([\w.]+)\s*\|\|\s*(\?\d+)::jsonb/gi,
				'(select json_group_array(json(value)) from (select value from json_each($1) union all select value from json_each($2)))'
			)
	)
			// Casts SQLite does without.
			.replace(/::(?:jsonb|json|text|int(?:eger)?|bigint|uuid|boolean|numeric|float8|double precision)(?:\[\])?(?!\w)/gi, '')
			// x->>'k' is text in Postgres (true is 'true'); SQLite's ->> gives 1 for it, so read x->'k' as Postgres would.
			.replace(/((?:[\w.]+|\([^()]*\))(?:\s*->\s*'[^']*')*)\s*->>\s*('[^']*')/g, 'pg_text($1->$2)')
			// x = any(array param): membership in the JSON array the parameter is bound as.
			.replace(/(<>|!=|=)\s*any\s*\(\s*(\?\d+)\s*\)/gi, (_m, op: string, p: string) => `${op === '=' ? 'in' : 'not in'} (select value from json_each(${p}))`)
			.replace(/\bis\s+not\s+distinct\s+from\b/gi, 'is')
			.replace(/\bis\s+distinct\s+from\b/gi, 'is not')
			.replace(/\bilike\b/gi, 'like')
			// The catalogue, as Postgres's information_schema shows it.
			.replace(/\binformation_schema\.tables\b/gi, "(select name as table_name, 'public' as table_schema from sqlite_master where type = 'table')")
			.replace(
				/\binformation_schema\.columns\b/gi,
				"(select m.name as table_name, c.name as column_name, c.cid + 1 as ordinal_position, lower(c.type) as data_type, case when c.\"notnull\" then 'NO' else 'YES' end as is_nullable, 'public' as table_schema from sqlite_master m join pragma_table_info(m.name) c where m.type = 'table')"
			)
			// update t r set / delete from t r where: SQLite wants AS for the alias.
			.replace(/\bupdate\s+(\w+)\s+(?!set\b)(\w+)\s+set\b/gi, 'update $1 as $2 set')
			.replace(/\bdelete\s+from\s+(\w+)\s+(?!where\b|returning\b)(\w+)\s+where\b/gi, 'delete from $1 as $2 where')
			// ... and its RETURNING names the target's columns bare.
			.replace(/^(\s*(?:update|delete\s+from)\s+\w+\s+as\s+(\w+)\b[\s\S]*\breturning\b)([\s\S]*)$/i, (_m, head: string, alias: string, list: string) =>
				head + list.replace(new RegExp(`\\b${alias}\\.`, 'g'), '')
			);
}

/** A parameter as SQLite binds it: arrays and objects as JSON (jsonb and any() read them so), booleans as 1/0. */
function bind(v: unknown): null | number | bigint | string | Uint8Array {
	if (v === undefined || v === null) return null;
	if (typeof v === 'boolean') return v ? 1 : 0;
	if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') return v;
	if (v instanceof Uint8Array) return v;
	if (v instanceof Date) return v.getTime();
	return JSON.stringify(v);
}

/**
 * The aliases a select gives to a condition (`a = b as same`, `exists (...) as any`, `x is null as gone`):
 * Postgres answers those with booleans, SQLite with 0 and 1.
 */
export function booleanAliases(sql: string): Set<string> {
	const out = new Set<string>();
	const head = /^\s*(?:with\b[\s\S]*?\)\s*)?select\s+(?:distinct\s+)?/i.exec(sql);
	if (!head) return out;
	const items: string[] = [];
	let depth = 0;
	let cur = '';
	let quote = false;
	for (let i = head[0].length; i < sql.length; i++) {
		const ch = sql[i]!;
		if (ch === "'") quote = !quote;
		if (!quote) {
			if (ch === '(') depth++;
			else if (ch === ')') depth--;
			else if (depth === 0 && ch === ',') {
				items.push(cur);
				cur = '';
				continue;
			} else if (depth === 0 && /^\sfrom\s/i.test(sql.slice(i, i + 6))) break;
		}
		cur += ch;
	}
	items.push(cur);
	for (const item of items) {
		const m = /^([\s\S]*?)\s+as\s+"?(\w+)"?\s*$/i.exec(item.trim());
		if (!m || /^\s*case\b/i.test(m[1]!)) continue;
		// The expression's own top level, with what is in parentheses left out.
		let top = '';
		let d = 0;
		for (const ch of m[1]!) {
			if (ch === '(') d++;
			if (d === 0) top += ch;
			if (ch === ')') d--;
		}
		if (/(<>|!=|<=|>=|=|<|>)|\bis\s+(not\s+)?null\b|^\s*(not\s+)?exists\b|\s(not\s+)?(in|like)\s/i.test(top)) out.add(m[2]!);
	}
	return out;
}

/** A row as pg gives it: booleans and parsed JSON where the column is declared so. */
function row(stmt: StatementSync, r: Record<string, unknown>, conditions: Set<string>): Record<string, unknown> {
	for (const c of stmt.columns()) {
		const v = r[c.name];
		if (v === null || v === undefined) continue;
		const type = (c.type ?? '').toLowerCase();
		if (type === BOOL || (!c.type && conditions.has(c.name))) r[c.name] = v === 1 || v === 1n || v === true;
		else if (type === JSON_TYPE && typeof v === 'string') {
			try {
				r[c.name] = JSON.parse(v);
			} catch {
				// Text that is not JSON stays as it is.
			}
		}
	}
	return r;
}

/** SQLite's extended constraint codes, as the Postgres SQLSTATE the gateway checks for (err.code). */
const SQLSTATE: Record<number, string> = {
	2067: '23505', // UNIQUE
	1555: '23505', // PRIMARY KEY
	787: '23503', // FOREIGN KEY
	1299: '23502', // NOT NULL
	275: '23514' // CHECK
};

/** A constraint error as pg reports it: the same code, so callers that recover from one still do. */
function asPg(err: unknown): unknown {
	const e = err as { errcode?: number; code?: string };
	const state = e.errcode !== undefined ? SQLSTATE[e.errcode] : undefined;
	if (state) Object.defineProperty(e, 'code', { value: state, configurable: true, writable: true });
	return err;
}

/** Statements in a script, split on semicolons outside quotes and comments. */
function statements(script: string): string[] {
	const out: string[] = [];
	let cur = '';
	let quote: string | null = null;
	for (let i = 0; i < script.length; i++) {
		const ch = script[i]!;
		if (quote) {
			cur += ch;
			if (ch === quote) quote = null;
		} else if (ch === "'" || ch === '"') {
			quote = ch;
			cur += ch;
		} else if (ch === '-' && script[i + 1] === '-') {
			while (i < script.length && script[i] !== '\n') i++;
			cur += '\n';
		} else if (ch === ';') {
			if (cur.trim()) out.push(cur.trim());
			cur = '';
		} else cur += ch;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

/**
 * `create table` without the column's inline check: SQLite cannot drop or replace a constraint, so a
 * check the schema replaces later (Postgres names it <table>_<column>_check) is left out here.
 */
function withoutCheck(stmt: string, column: string): string {
	const at = new RegExp(`\\n\\s*${column}\\s`, 'i').exec(stmt);
	if (!at) return stmt;
	const check = /\bcheck\s*\(/i.exec(stmt.slice(at.index));
	if (!check) return stmt;
	const start = at.index + check.index;
	const end = stmt.slice(at.index, start).includes(',') ? -1 : start;
	if (end < 0) return stmt;
	let depth = 0;
	for (let i = start + check[0].length - 1; i < stmt.length; i++) {
		if (stmt[i] === '(') depth++;
		else if (stmt[i] === ')' && --depth === 0) return stmt.slice(0, start) + stmt.slice(i + 1);
	}
	return stmt;
}

/**
 * The schema's idempotent migrations in SQLite: a column added only when it is missing (a unique one
 * with an index of its own), and what SQLite cannot alter (constraints, defaults) left as it is.
 */
function migrateStatement(db: Database, stmt: string, droppedDefaults: Set<string>, replacedChecks: Set<string>): void {
	const create = /^create\s+table\s+if\s+not\s+exists\s+(\w+)/i.exec(stmt);
	if (create) {
		for (const name of replacedChecks) {
			const prefix = `${create[1]}_`;
			if (name.startsWith(prefix) && name.endsWith('_check')) stmt = withoutCheck(stmt, name.slice(prefix.length, -'_check'.length));
		}
	}
	const add = /^alter\s+table\s+(\w+)\s+add\s+column\s+(?:if\s+not\s+exists\s+)?(\w+)\s+([\s\S]+)$/i.exec(stmt);
	if (add) {
		const [, table, column, rest] = add as unknown as [string, string, string, string];
		const has = db.prepare(`select 1 from pragma_table_info(?) where name = ?`).get(table, column);
		if (has) return;
		const unique = /\bunique\b/i.test(rest);
		let def = ddlTypes(toSqlite(rest.replace(/\bunique\b/gi, '')));
		// A default the schema drops again only fills the rows already there: new rows get none.
		const fill = droppedDefaults.has(`${table}.${column}`) ? /\s+default\s+('[^']*'|[^\s,]+)/i.exec(def) : null;
		if (fill) def = def.replace(fill[0], '');
		db.exec(`alter table ${table} add column ${column} ${def}`);
		if (fill) db.exec(`update ${table} set ${column} = ${fill[1]}`);
		if (unique) db.exec(`create unique index if not exists ${table}_${column}_unique on ${table}(${column})`);
		return;
	}
	if (/^alter\s+table\s+\w+\s+(drop\s+constraint|alter\s+column|add\s+constraint)/i.test(stmt)) return;
	const drop = /^alter\s+table\s+(\w+)\s+drop\s+column\s+(?:if\s+exists\s+)?(\w+)/i.exec(stmt);
	if (drop) {
		const [, table, column] = drop as unknown as [string, string, string];
		if (!db.prepare(`select 1 from pragma_table_info(?) where name = ?`).get(table, column)) return;
		// SQLite will not drop a column an index names: drop those indexes first, as Postgres does.
		const indexes = db
			.prepare(`select il.name from pragma_index_list(?) il where il.origin = 'c' and exists (select 1 from pragma_index_info(il.name) ii where ii.name = ?)`)
			.all(table, column) as { name: string }[];
		for (const { name } of indexes) db.exec(`drop index if exists "${name}"`);
		db.exec(`alter table ${table} drop column ${column}`);
		return;
	}
	const seq = /^create\s+sequence\s+if\s+not\s+exists\s+(\w+)/i.exec(stmt);
	if (seq) {
		db.exec(`create table if not exists gateway_sequences (name text primary key, value integer not null)`);
		db.prepare(`insert or ignore into gateway_sequences (name, value) values (?, 0)`).run(seq[1]!);
		return;
	}
	const dropSeq = /^drop\s+sequence\s+if\s+exists\s+(\w+)/i.exec(stmt);
	if (dropSeq) {
		db.exec(`create table if not exists gateway_sequences (name text primary key, value integer not null)`);
		db.prepare(`delete from gateway_sequences where name = ?`).run(dropSeq[1]!);
		return;
	}
	db.exec(ddlTypes(toSqlite(stmt)));
}

export async function openSqlite(file?: string): Promise<Db> {
	let sqlite: typeof import('node:sqlite') | undefined;
	try {
		sqlite = await import('node:sqlite');
	} catch {
		// Older Node has no node:sqlite, or only behind a flag.
	}
	// Rows need each column's declared type (StatementSync.columns, Node 22.16 and 23.11).
	if (!sqlite || typeof sqlite.StatementSync.prototype.columns !== 'function')
		throw new Error(`the SQLite store needs Node 22.16 or later (this is ${process.version}); or pick postgres or pglite`);
	if (file && file !== ':memory:') await mkdir(path.dirname(file), { recursive: true });
	const db = new sqlite.DatabaseSync(file ?? ':memory:');
	db.exec('pragma foreign_keys = on');
	if (file && file !== ':memory:') db.exec('pragma journal_mode = wal; pragma busy_timeout = 5000');
	db.function('greatest', { varargs: true, deterministic: true }, (...a: unknown[]) => a.filter((x) => x !== null).reduce<unknown>((m, x) => (m === null || (x as number) > (m as number) ? x : m), null) as never);
	db.function('least', { varargs: true, deterministic: true }, (...a: unknown[]) => a.filter((x) => x !== null).reduce<unknown>((m, x) => (m === null || (x as number) < (m as number) ? x : m), null) as never);
	db.function('gen_random_uuid', () => crypto.randomUUID());
	db.function('now', () => Date.now());
	// A JSON value as Postgres's ->> gives it: strings unquoted, everything else as its JSON text, null as NULL.
	db.function('pg_text', { deterministic: true }, (json: unknown) => {
		if (typeof json !== 'string') return null;
		const v: unknown = JSON.parse(json);
		return v === null ? null : typeof v === 'string' ? v : JSON.stringify(v);
	});
	// Comma-separated address lists as one: each address once, in the order the lists first give it (store.ts setEmails).
	db.function('merge_emails', { varargs: true, deterministic: true }, (...lists: unknown[]) =>
		[...new Set(lists.flatMap((l) => (typeof l === 'string' ? l.split(',') : [])).filter((e) => e !== ''))].join(',')
	);
	const cache = new Map<string, StatementSync>();
	const conditions = new Map<string, Set<string>>();
	const conditionsOf = (sql: string) => {
		let c = conditions.get(sql);
		if (!c) conditions.set(sql, (c = booleanAliases(sql)));
		return c;
	};
	const prepare = (sql: string) => {
		let s = cache.get(sql);
		if (!s) {
			try {
				s = db.prepare(toSqlite(sql));
			} catch (err) {
				throw new Error(`${(err as Error).message}, in: ${toSqlite(sql).replace(/\s+/g, ' ').slice(0, 300)}`);
			}
			cache.set(sql, s);
		}
		return s;
	};
	const store: Db = {
		dialect: 'sqlite',
		async query<T>(sql: string, params: unknown[] = []) {
			// A serial column's next value: AUTOINCREMENT's own counter, which explicit values move on too.
			const serial = /nextval\(pg_get_serial_sequence\('(\w+)', '(\w+)'\)\)/i.exec(sql);
			if (serial) {
				const [, table, column] = serial as unknown as [string, string, string];
				db.prepare(
					`insert into sqlite_sequence (name, seq) select ?, (select coalesce(max(${column}), 0) from ${table}) where not exists (select 1 from sqlite_sequence where name = ?)`
				).run(table, table);
				const next = db.prepare('update sqlite_sequence set seq = seq + 1 where name = ? returning seq').get(table) as { seq: number };
				sql = sql.replace(serial[0], String(next.seq));
			}
			// nextval: SQLite has no sequences; the schema keeps their values in gateway_sequences.
			const seq = /nextval\('(\w+)'\)/i.exec(sql);
			if (seq) {
				const next = db.prepare(`update gateway_sequences set value = value + 1 where name = ? returning value`).get(seq[1]!) as { value: number };
				sql = sql.replace(seq[0], String(next.value));
			}
			// A statement with a sequence's value in it is used once, so it is not kept.
			const s = serial || seq ? db.prepare(toSqlite(sql)) : prepare(sql);
			const bound = params.map(bind);
			try {
				if (s.columns().length === 0) {
					s.run(...bound);
					return [];
				}
				const bools = conditionsOf(sql);
				return s.all(...bound).map((r) => row(s, r as Record<string, unknown>, bools)) as T[];
			} catch (err) {
				throw asPg(err);
			}
		},
		async exec(sql) {
			const all = statements(sql);
			const droppedDefaults = new Set(
				all.flatMap((s) => {
					const m = /^alter\s+table\s+(\w+)\s+alter\s+column\s+(\w+)\s+drop\s+default$/i.exec(s);
					return m ? [`${m[1]}.${m[2]}`] : [];
				})
			);
			const replacedChecks = new Set(
				all.flatMap((s) => {
					const m = /^alter\s+table\s+\w+\s+drop\s+constraint\s+(?:if\s+exists\s+)?(\w+)$/i.exec(s);
					return m ? [m[1]!] : [];
				})
			);
			for (const stmt of all) {
				try {
					migrateStatement(db, stmt, droppedDefaults, replacedChecks);
				} catch (err) {
					throw new Error(`${(err as Error).message}, in: ${stmt.replace(/\s+/g, ' ').slice(0, 200)}`);
				}
			}
		},
		async close() {
			cache.clear();
			db.close();
		}
	};
	return store;
}
