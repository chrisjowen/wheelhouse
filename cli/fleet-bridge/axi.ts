import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Infinitary's own command, `infinitary-axi` (Infinitary docs/axi-commands.md, "Infinitary
 * from your terminal"): the bridge's only way into Infinitary. It reads the published views
 * (`api inf:sql:query`) and drops notes into the Inbox (`note`, `receipts`), and nothing else:
 * the command acts as the person, with no narrower grant, so the bridge keeps to reads and
 * notes.
 *
 * Infinitary refuses the command to any program it started itself, directly or through
 * programs it started ("Never the crew's"), so the bridge that runs it is the person's own
 * program, started from their terminal, never by Infinitary: Infinitary's MCP connection is
 * a separate face (mcp.ts) that only talks to it.
 */

/** Why the command gave no answer, in a word the bridge and the panel act on. */
export type AxiTrouble =
	/** No command found. */
	| 'missing'
	/** Infinitary is not running (`NO_CHANNEL`). */
	| 'closed'
	/** The Infinitary command is switched off in Settings → Integrations. */
	| 'off'
	/** Infinitary refused it as a program it started. */
	| 'crew'
	/** Any other refusal, with Infinitary's words. */
	| 'refused';

export type AxiAnswer<T> =
	{ ok: true; value: T } | { ok: false; trouble: AxiTrouble; message: string };

export interface AxiOptions {
	/** The command, when it is not found by name. */
	command?: string | null;
	/** Infinitary's data folder, for a copy that is not the release's own. */
	data?: string | null;
	env?: NodeJS.ProcessEnv;
	/** Runs the command; the tests stand in for it. */
	run?: (
		file: string,
		args: string[],
		env: NodeJS.ProcessEnv
	) => Promise<{ code: number; stdout: string }>;
}

/** Where the command is: as named, on the PATH, linked by Settings, or inside the app. */
export function findAxi(env: NodeJS.ProcessEnv, named?: string | null): string | null {
	if (named) return existsSync(named) ? named : null;
	if (env.INFINITARY_AXI && existsSync(env.INFINITARY_AXI)) return env.INFINITARY_AXI;
	for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
		const f = path.join(dir, 'infinitary-axi');
		if (existsSync(f)) return f;
	}
	for (const f of [
		'/usr/local/bin/infinitary-axi',
		'/Applications/Infinitary.app/Contents/Resources/axi-bin/infinitary-axi'
	])
		if (existsSync(f)) return f;
	return null;
}

const runFile = (file: string, args: string[], env: NodeJS.ProcessEnv) =>
	new Promise<{ code: number; stdout: string }>((resolve) => {
		execFile(file, args, { env, maxBuffer: 8 << 20, timeout: 60_000 }, (err, stdout) => {
			const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
			resolve({ code, stdout: String(stdout ?? '') });
		});
	});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What a refusal's words say it was. */
export function troubleOf(text: string): AxiTrouble {
	if (/NO_CHANNEL/.test(text)) return 'closed';
	if (/is off in Settings/i.test(text)) return 'off';
	if (/never for the crew/i.test(text)) return 'crew';
	return 'refused';
}

const ADVICE: Record<AxiTrouble, string> = {
	missing:
		'Infinitary’s command was not found. Install Infinitary, or name its command with wheelhouse fleet-bridge infinitary --axi <path>.',
	closed: 'Infinitary is not running.',
	off: 'The Infinitary command is off. Turn it on in Infinitary: Settings → Integrations → Infinitary command.',
	crew: 'Infinitary refused the bridge as a program it started. Start the bridge from your own terminal: wheelhouse fleet-bridge start.',
	refused: 'Infinitary refused the request.'
};

export class Axi {
	constructor(private opts: AxiOptions = {}) {}

	private env(): NodeJS.ProcessEnv {
		const env = { ...(this.opts.env ?? process.env) };
		if (this.opts.data) env.INFINITARY_DATA = this.opts.data;
		return env;
	}

	/** One verb, answered as JSON. */
	async call<T = Obj>(args: string[]): Promise<AxiAnswer<T>> {
		const env = this.env();
		const file = findAxi(env, this.opts.command);
		if (!file) return { ok: false, trouble: 'missing', message: ADVICE.missing };
		const { code, stdout } = await (this.opts.run ?? runFile)(file, [...args, '--json'], env);
		let parsed: unknown = null;
		try {
			parsed = JSON.parse(stdout);
		} catch {
			parsed = null;
		}
		if (code === 0 && isObj(parsed) && parsed.error === undefined)
			return { ok: true, value: parsed as T };
		const words =
			(isObj(parsed) && typeof parsed.error === 'string' ? parsed.error : null) ??
			(isObj(parsed) && isObj(parsed.error) && typeof parsed.error.message === 'string'
				? parsed.error.message
				: null) ??
			stdout.trim().slice(0, 400);
		const trouble = troubleOf(`${words}\n${stdout}`);
		return {
			ok: false,
			trouble,
			message: trouble === 'refused' && words ? words : ADVICE[trouble]
		};
	}

	/** A query over Infinitary's published views, as rows keyed by column. */
	async sql(sql: string, params: unknown[], views: string[]): Promise<AxiAnswer<Obj[]>> {
		const got = await this.call(['api', 'inf:sql:query', JSON.stringify({ sql, params, views })]);
		if (!got.ok) return got;
		const v = isObj(got.value.value) ? got.value.value : got.value;
		const columns = Array.isArray(v.columns) ? (v.columns as string[]) : [];
		const rows = Array.isArray(v.rows) ? v.rows : [];
		return {
			ok: true,
			value: rows.map((row) =>
				Array.isArray(row)
					? Object.fromEntries(columns.map((c, i) => [c, row[i]]))
					: isObj(row)
						? row
						: {}
			)
		};
	}

	/** `v_version_v1`: the published views' version. */
	async viewsVersion(): Promise<AxiAnswer<{ major: number; minor: number }>> {
		const got = await this.sql('SELECT major, minor FROM v_version_v1', [], ['v_version_v1']);
		if (!got.ok) return got;
		const row = got.value[0] ?? {};
		return { ok: true, value: { major: Number(row.major), minor: Number(row.minor) } };
	}

	/** One note in Infinitary's Inbox; the same request id again records it once. */
	note(
		words: string,
		requestId: string,
		source: string
	): Promise<
		AxiAnswer<{ event: string; recorded: boolean; duplicate?: boolean; listening: number }>
	> {
		return this.call(['note', words, '--request-id', requestId, '--source', source]);
	}

	/** Each note recorded and each one handled after a cursor, oldest first. */
	receipts(after: number): Promise<
		AxiAnswer<{
			receipts: {
				seq: number;
				event: string;
				state: 'recorded' | 'handled';
				request_id?: string;
			}[];
			cursor: number;
			more: boolean;
		}>
	> {
		return this.call(['receipts', '--after', String(after)]);
	}
}
