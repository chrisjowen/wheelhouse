// Docket Cloud, as Fleetyard uses it (docs/teams.md). Fleetyard is an org operator: with the org's
// master key it makes one database per team through the org admin API (docket-cloud docs/org-api.md)
// and issues each a read-only key. Everything the portal shows is read with that team's own key:
// the documents API (`docket cloud pull`'s) and the workspace's MCP endpoint. The only thing Fleetyard
// writes is what crews file through it (src/teams/facts.ts), with a second, write-only key per team.

export interface DocketConfig {
	/** Docket Cloud's origin, e.g. https://docket.example. */
	url: string;
	/** The org Fleetyard operates. */
	org: string;
	/** The org's master admin key (dmk_…). Never logged or shown. */
	masterKey: string;
}

export class DocketError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string
	) {
		super(message);
	}
	/** The key was refused: revoked, expired, or for another database. */
	get badKey() {
		return this.status === 401 || this.code === 'invalid_token';
	}
}

export interface DocketKey {
	id: string;
	/** Shown once by Docket; Fleetyard seals it straight away. */
	key: string;
	expiresAt: number;
}

export interface DocketDocument {
	path: string;
	raw: string;
	revision: number;
	updatedAt: number;
}

export interface SearchMatch {
	id: string;
	type: string;
	title: string;
	confidence?: number;
}

/** One MCP tool call the portal made, as its Chat shows it. */
export interface ToolCall {
	tool: string;
	args: Record<string, unknown>;
	found: number;
}

const TIMEOUT_MS = 15_000;
/** Pages of the documents API, at most; 500 documents a page. */
const MAX_PAGES = 20;

export class DocketCloud {
	private base: string;
	constructor(
		private config: DocketConfig,
		private fetcher: typeof fetch = fetch
	) {
		this.base = config.url.replace(/\/$/, '');
	}

	get org() {
		return this.config.org;
	}

	private async call(method: string, path: string, bearer: string, body?: unknown): Promise<any> {
		let res: Response;
		try {
			res = await this.fetcher(`${this.base}${path}`, {
				method,
				headers: {
					authorization: `Bearer ${bearer}`,
					accept: 'application/json',
					...(body === undefined ? {} : { 'content-type': 'application/json' })
				},
				body: body === undefined ? undefined : JSON.stringify(body),
				// Never followed: fetch drops the key on the way to another origin, and Docket then refuses
				// every call as a bad key. A key goes only to the address WHC_DOCKET_URL names.
				redirect: 'manual',
				signal: AbortSignal.timeout(TIMEOUT_MS)
			});
		} catch (err) {
			throw new DocketError(0, 'unreachable', `Docket Cloud could not be reached (${(err as Error).name === 'TimeoutError' ? 'timed out' : 'no connection'}).`);
		}
		if (res.status >= 300 && res.status < 400) {
			let to: string | undefined;
			try {
				to = new URL(res.headers.get('location') ?? '', `${this.base}${path}`).origin;
			} catch {
				// No usable address: say only that it moved.
			}
			throw new DocketError(res.status, 'moved', `Docket Cloud has moved${to && to !== this.base ? ` to ${to}` : ''}; this gateway's WHC_DOCKET_URL still names ${this.base}.`);
		}
		if (res.status === 204) return undefined;
		const text = await res.text();
		let data: any;
		try {
			data = text ? JSON.parse(text) : {};
		} catch {
			data = {};
		}
		if (!res.ok) {
			const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
			// Docket's own words, never echoing anything we sent.
			const why = typeof data.error_description === 'string' ? data.error_description.slice(0, 300) : `HTTP ${res.status}`;
			throw new DocketError(res.status, code, why);
		}
		return data;
	}

	private admin(method: string, path: string, body?: unknown) {
		return this.call(method, `/api/admin/o/${encodeURIComponent(this.config.org)}${path}`, this.config.masterKey, body);
	}

	// ---- the org admin API, with the master key ----

	/**
	 * Makes a team's database with the seed ontology, or returns the one already made for it: Docket
	 * is idempotent on `owner_ref`, so a retry after a failure is safe. Docket picks the slug.
	 */
	async createDatabase(opts: { name: string; ownerRef: string; ontologyYaml: string }): Promise<{ slug: string }> {
		const r = await this.admin('POST', '/databases', { name: opts.name.slice(0, 80), owner_ref: opts.ownerRef, ontology: { inline_yaml: opts.ontologyYaml } });
		if (typeof r?.slug !== 'string') throw new DocketError(502, 'bad_response', 'Docket Cloud did not say which database it made.');
		return { slug: r.slug };
	}

	/** A key for one database that can only read it (`docket:read`), or only write to it (`docket:write`). */
	async issueKey(db: string, description: string, scope: 'docket:read' | 'docket:write', ttlDays = 90): Promise<DocketKey> {
		const r = await this.admin('POST', `/databases/${encodeURIComponent(db)}/keys`, { description, ttl_days: ttlDays, scopes: [scope] });
		if (typeof r?.key !== 'string' || typeof r?.id !== 'string') throw new DocketError(502, 'bad_response', 'Docket Cloud did not return a key.');
		return { id: r.id, key: r.key, expiresAt: Date.parse(r.expires_at) || Date.now() + ttlDays * 86_400_000 };
	}

	/** Publishes a new version of a database's ontology: a team made with an older seed gets the current one. */
	async publishOntology(db: string, ontologyYaml: string): Promise<void> {
		await this.admin('PUT', `/databases/${encodeURIComponent(db)}/ontology`, { ontology: { inline_yaml: ontologyYaml } });
	}

	async revokeKey(db: string, id: string): Promise<void> {
		try {
			await this.admin('DELETE', `/databases/${encodeURIComponent(db)}/keys/${encodeURIComponent(id)}`);
		} catch (err) {
			// Already gone is what we wanted.
			if (!(err instanceof DocketError && err.status === 404)) throw err;
		}
	}

	// ---- reading a team's database, with its own key ----

	/** Every document crews filed into the database (`origin=cloud`), with its text. */
	async documents(db: string, key: string): Promise<DocketDocument[]> {
		const out: DocketDocument[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const q = new URLSearchParams({ origin: 'cloud', include: 'raw' });
			if (cursor) q.set('cursor', cursor);
			const r = await this.call('GET', `${this.workspace(db)}/documents?${q}`, key);
			for (const d of Array.isArray(r?.documents) ? r.documents : []) {
				if (typeof d?.path !== 'string' || typeof d?.raw !== 'string') continue;
				out.push({ path: d.path, raw: d.raw, revision: Number(d.revision) || 0, updatedAt: Date.parse(d.updatedAt) || 0 });
			}
			cursor = typeof r?.next === 'string' ? r.next : undefined;
			if (!cursor) break;
		}
		return out;
	}

	/** `docket_search` on the database's MCP endpoint: only what is relevant, most relevant first. */
	async search(db: string, key: string, query: string, limit = 8): Promise<SearchMatch[]> {
		const result = await this.tool(db, key, 'docket_search', { query: query.slice(0, 500), limit });
		const matches = result?.structuredContent?.matches;
		if (!Array.isArray(matches)) return [];
		return matches
			.filter((m: any) => typeof m?.id === 'string' && typeof m?.type === 'string')
			.map((m: any) => ({ id: m.id, type: m.type, title: typeof m.title === 'string' ? m.title : m.id, confidence: typeof m.confidence === 'number' ? m.confidence : undefined }));
	}

	// ---- writing what a crew filed, with the team's write key ----

	/**
	 * `docket_remember`: one resource with its links and evidence, checked by Docket against the
	 * database's ontology. Docket stamps the key as the observer; refusals come back as a DocketError.
	 */
	async remember(db: string, key: string, args: Record<string, unknown>): Promise<{ warnings: string[] }> {
		const result = await this.tool(db, key, 'docket_remember', args);
		const diagnostics = result?.structuredContent?.diagnostics;
		const warnings = Array.isArray(diagnostics) ? diagnostics.filter((d: any) => d?.severity === 'warning' && typeof d.message === 'string').map((d: any) => String(d.message).slice(0, 300)) : [];
		return { warnings: warnings.slice(0, 10) };
	}

	/** One MCP tool call (Streamable HTTP, one JSON-RPC message per POST). */
	async tool(db: string, key: string, name: string, args: Record<string, unknown>): Promise<any> {
		const r = await this.call('POST', `/mcp/${encodeURIComponent(this.config.org)}/${encodeURIComponent(db)}`, key, {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name, arguments: args }
		});
		if (r?.error) throw new DocketError(502, 'mcp_error', typeof r.error.message === 'string' ? r.error.message.slice(0, 300) : 'The tool call failed.');
		if (r?.result?.isError) {
			const text = r.result.content?.find?.((c: any) => c?.type === 'text')?.text;
			throw new DocketError(502, 'tool_error', typeof text === 'string' ? text.slice(0, 300) : 'The tool call failed.');
		}
		return r?.result;
	}

	private workspace(db: string) {
		return `/api/o/${encodeURIComponent(this.config.org)}/w/${encodeURIComponent(db)}`;
	}
}
