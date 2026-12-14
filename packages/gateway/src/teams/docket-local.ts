// A stand-in for Docket Cloud on this computer (WHC_DOCKET=local), as the local provisioner stands in
// for hosted machines: `npm run dev`, the tests and the demo run teams against it. It answers the
// part of Docket Cloud's API that Fleetyard calls, the same way (docs/teams.md, "Docket Cloud"):
// the org admin API with a master key, reads with a key that reaches its own database only, and
// `docket_remember` with a write key, stamped as Docket Cloud stamps a key the org admin API issued.
// Documents live in memory.
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { parse, stringify } from 'yaml';

interface Database {
	id: string;
	slug: string;
	name: string;
	ownerRef: string;
	ontology: string;
	ontologyVersion: number;
	docs: Map<string, { raw: string; revision: number; updatedAt: number }>;
}

interface Key {
	id: string;
	db: string;
	scopes: string[];
	expiresAt: number;
	revokedAt?: number;
}

/** A request the stand-in answered: which database, and which key (by id) asked. */
export interface LocalCall {
	method: string;
	path: string;
	db?: string;
	keyId?: string;
	status: number;
}

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class LocalDocket {
	readonly org = 'fleetyard-local';
	readonly masterKey = `dmk_${crypto.randomBytes(24).toString('base64url')}`;
	private dbs = new Map<string, Database>();
	private keys = new Map<string, Key>();
	readonly calls: LocalCall[] = [];
	private server?: http.Server;
	url = '';

	async listen(): Promise<string> {
		this.server = http.createServer((req, res) => void this.handle(req, res).catch(() => this.reply(res, 500, { error: 'server_error' })));
		await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()));
		this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
		return this.url;
	}

	async close() {
		if (!this.server) return;
		this.server.closeAllConnections();
		await new Promise<void>((r) => this.server!.close(() => r()));
	}

	/** Files documents into a database, as a crew writing over MCP would (demo and tests only). */
	seed(slug: string, docs: { path: string; raw: string; at?: number }[]) {
		const db = this.dbs.get(slug);
		if (!db) throw new Error(`no database ${slug}`);
		for (const d of docs) {
			const known = db.docs.get(d.path);
			db.docs.set(d.path, { raw: d.raw, revision: (known?.revision ?? 0) + 1, updatedAt: d.at ?? Date.now() });
		}
	}

	databaseFor(ownerRef: string) {
		return [...this.dbs.values()].find((d) => d.ownerRef === ownerRef);
	}

	/** Revokes every key of a database, as Docket's ops or the org admin API can. */
	revokeAll(slug: string) {
		for (const k of this.keys.values()) if (k.db === slug) k.revokedAt = Date.now();
	}

	private reply(res: http.ServerResponse, status: number, body?: unknown) {
		res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
		res.end(body === undefined ? '' : JSON.stringify(body));
	}

	private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
		const url = new URL(req.url ?? '/', 'http://x');
		const p = url.pathname;
		const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? '';
		let body: any = {};
		if (req.method === 'POST' || req.method === 'PUT') {
			let text = '';
			for await (const c of req) text += c;
			try {
				body = text ? JSON.parse(text) : {};
			} catch {
				return this.reply(res, 400, { error: 'invalid_request', error_description: 'The body is not JSON.' });
			}
		}
		const call: LocalCall = { method: req.method ?? 'GET', path: p, status: 0 };
		this.calls.push(call);
		const send = (status: number, v?: unknown) => {
			call.status = status;
			this.reply(res, status, v);
		};
		const refuse = () => send(401, { error: 'invalid_token', error_description: 'The key is not valid here.' });

		// ---- the org admin API: the master key ----
		const admin = new RegExp(`^/api/admin/o/${this.org}(/.*)$`).exec(p);
		if (p.startsWith('/api/admin/')) {
			if (!admin || bearer !== this.masterKey) return refuse();
			const rest = admin[1]!;
			if (req.method === 'POST' && rest === '/databases') {
				const ownerRef = String(body.owner_ref ?? '');
				const name = String(body.name ?? '').trim();
				const yaml = body.ontology?.inline_yaml;
				if (!ownerRef || !name || typeof yaml !== 'string') return send(400, { error: 'invalid_request', error_description: 'name, owner_ref and ontology are required.' });
				try {
					const o = parse(yaml);
					if (!o?.resourceTypes) throw new Error('no resourceTypes');
				} catch {
					return send(400, { error: 'invalid_request', error_description: 'The ontology does not parse.' });
				}
				const known = this.databaseFor(ownerRef);
				// As Docket Cloud: the same owner_ref with another ontology is a conflict, not the same database.
				if (known && known.ontology !== yaml) return send(409, { error: 'conflict', error_description: 'A database already has this owner_ref, with another ontology.' });
				if (known) return send(200, this.dbView(known));
				const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'db'}-${crypto.randomBytes(3).toString('hex')}`;
				const db: Database = { id: crypto.randomUUID(), slug, name, ownerRef, ontology: yaml, ontologyVersion: 1, docs: new Map() };
				this.dbs.set(slug, db);
				call.db = slug;
				return send(201, this.dbView(db));
			}
			const onto = /^\/databases\/([a-z0-9-]+)\/ontology$/.exec(rest);
			if (onto && req.method === 'PUT') {
				const db = this.dbs.get(onto[1]!);
				if (!db) return send(404, { error: 'not_found', error_description: 'No such database.' });
				call.db = db.slug;
				const yaml = body.ontology?.inline_yaml;
				try {
					if (typeof yaml !== 'string' || !parse(yaml)?.resourceTypes) throw new Error('no resourceTypes');
				} catch {
					return send(400, { error: 'invalid_request', error_description: 'The ontology does not parse.' });
				}
				db.ontology = yaml;
				db.ontologyVersion++;
				return send(200, { version: db.ontologyVersion, published_at: new Date().toISOString() });
			}
			const keys = /^\/databases\/([a-z0-9-]+)\/keys(?:\/([0-9a-f-]+))?$/.exec(rest);
			if (keys) {
				const db = this.dbs.get(keys[1]!);
				if (!db) return send(404, { error: 'not_found', error_description: 'No such database.' });
				call.db = db.slug;
				if (req.method === 'POST' && !keys[2]) {
					const scopes: string[] = Array.isArray(body.scopes) ? body.scopes : ['docket:read', 'docket:write'];
					const ttl = Math.min(90, Math.max(1, Number(body.ttl_days) || 90));
					const key = `dkt_${crypto.randomBytes(24).toString('base64url')}`;
					const k: Key = { id: crypto.randomUUID(), db: db.slug, scopes, expiresAt: Date.now() + ttl * 86_400_000 };
					this.keys.set(hash(key), k);
					return send(201, { id: k.id, prefix: key.slice(0, 12), key, created_at: new Date().toISOString(), expires_at: new Date(k.expiresAt).toISOString() });
				}
				if (req.method === 'DELETE' && keys[2]) {
					const k = [...this.keys.values()].find((x) => x.id === keys[2] && x.db === db.slug && !x.revokedAt);
					if (!k) return send(404, { error: 'not_found', error_description: 'No such key.' });
					k.revokedAt = Date.now();
					call.status = 204;
					res.writeHead(204);
					return res.end();
				}
			}
			return send(404, { error: 'not_found', error_description: 'Not found.' });
		}

		// ---- reads: a key for this database only ----
		const read = new RegExp(`^/(?:api/o/${this.org}/w/([a-z0-9-]+)/documents|mcp/${this.org}/([a-z0-9-]+))$`).exec(p);
		if (!read) return send(404, { error: 'not_found', error_description: 'Not found.' });
		const slug = read[1] ?? read[2]!;
		const key = this.keys.get(hash(bearer));
		call.keyId = key?.id;
		call.db = slug;
		const db = this.dbs.get(slug);
		if (!key || key.revokedAt || key.expiresAt < Date.now() || key.db !== slug || !db) return refuse();
		const writing = !!read[2] && req.method === 'POST' && body?.params?.name === 'docket_remember';
		if (!key.scopes.includes(writing ? 'docket:write' : 'docket:read')) return send(403, { error: 'insufficient_scope', error_description: writing ? 'This key cannot write.' : 'This key cannot read.' });

		if (read[1] && req.method === 'GET') {
			if (url.searchParams.get('origin') !== 'cloud') return send(400, { error: 'invalid_request', error_description: 'origin is cli or cloud.' });
			const documents = [...db.docs]
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([path, d]) => ({ path, hash: hash(d.raw), origin: 'cloud', originRef: null, revision: d.revision, updatedAt: new Date(d.updatedAt).toISOString(), ...(url.searchParams.get('include') === 'raw' ? { raw: d.raw } : {}) }));
			return send(200, { documents });
		}
		if (read[2] && req.method === 'POST') {
			if (body?.method !== 'tools/call') return send(200, { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32601, message: 'Only tools/call here.' } });
			const name = body.params?.name;
			const args = body.params?.arguments ?? {};
			if (name === 'docket_search') return send(200, { jsonrpc: '2.0', id: body.id, result: this.search(db, String(args.query ?? ''), Number(args.limit) || 10) });
			if (name === 'docket_remember') return send(200, { jsonrpc: '2.0', id: body.id, result: this.remember(db, key, args) });
			if (name === 'docket_get') return send(200, { jsonrpc: '2.0', id: body.id, result: this.get(db, String(args.id ?? '')) });
			if (name === 'docket_ontology') return send(200, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: db.ontology }], structuredContent: { version: db.ontologyVersion, yaml: db.ontology } } });
			return send(200, { jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: `The stand-in has no tool ${String(name).slice(0, 40)}.` }] } });
		}
		return send(405, { error: 'invalid_request', error_description: 'Method not allowed.' });
	}

	/**
	 * `docket_remember`, as Docket Cloud answers it for a key the org admin API issued: checked against
	 * the database's ontology, every observation stamped with the key's service account as the observer
	 * (the writer's own `observedBy` kept as `reportedBy`) and acting for no one, then merged into the
	 * resource's document: given attributes replace, links and evidence add up, a body replaces.
	 */
	private remember(db: Database, key: Key, args: any) {
		const refuse = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });
		const ontology = parse(db.ontology) as { resourceTypes?: Record<string, unknown>; relationships?: Record<string, { from: string[]; to: string[] }>; sources?: Record<string, unknown> };
		const id = typeof args?.id === 'string' ? args.id : '';
		const type = typeof args?.type === 'string' ? args.type : '';
		if (!id || !type || typeof args.title !== 'string') return refuse('id, type and title are required.');
		if (!ontology.resourceTypes?.[type]) return refuse(`The ontology has no resource type ${type}.`);
		const evidence = [...(args.evidence ?? []), ...(args.links ?? []).flatMap((l: any) => l?.evidence ?? [])];
		for (const e of evidence) if (e?.source && !ontology.sources?.[e.source]) return refuse(`The ontology has no evidence source ${e.source}.`);
		const at = new Date().toISOString();
		const stamp = (list: unknown) =>
			(Array.isArray(list) ? list : []).map(({ observedBy, ...e }: Record<string, unknown>) => ({
				...e,
				observedAt: e.observedAt ?? at,
				observedBy: `org-admin/${db.id}/write (token ${key.id.slice(0, 8)}…)`,
				...(observedBy ? { reportedBy: observedBy } : {}),
				session: `req_${crypto.randomBytes(6).toString('hex')}`
			}));
		const path = `.docket/resources/${type}/${id.slice(type.length + 1)}.md`;
		const known = db.docs.get(path);
		if (!known && !args.evidence?.length) return refuse('A new resource needs at least one evidence entry.');
		const fm = (known ? (parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(known.raw)?.[1] ?? '') ?? {}) : {}) as Record<string, any>;
		const links: any[] = Array.isArray(fm.links) ? fm.links : [];
		for (const l of Array.isArray(args.links) ? args.links : []) {
			const toType = String(l?.target).split('.')[0]!;
			const rel = ontology.relationships?.[l?.rel];
			if (!rel || !rel.from.includes(type) || !rel.to.includes(toType)) return refuse(`The ontology has no ${String(l?.rel)} from ${type} to ${toType}.`);
			const same = links.find((x) => x.rel === l.rel && x.target === l.target);
			if (!same && !l.evidence?.length) return refuse(`A new link (${l.rel} ${l.target}) needs its own evidence.`);
			if (same) same.evidence = [...(same.evidence ?? []), ...stamp(l.evidence)];
			else links.push({ rel: l.rel, target: l.target, evidence: stamp(l.evidence) });
		}
		const attributes = { ...(fm.attributes ?? {}), ...(args.attributes ?? {}) };
		const next: Record<string, unknown> = { id, type, title: args.title };
		if (Object.keys(attributes).length) next.attributes = attributes;
		if (links.length) next.links = links;
		next.evidence = [...(fm.evidence ?? []), ...stamp(args.evidence)];
		const body = typeof args.body === 'string' ? args.body : known ? known.raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim() : '';
		db.docs.set(path, { raw: `---\n${stringify(next, { lineWidth: 0 })}---\n\n${body}\n`, revision: (known?.revision ?? 0) + 1, updatedAt: Date.now() });
		return { content: [{ type: 'text', text: `Remembered ${id}.` }], structuredContent: { id, diagnostics: [] } };
	}

	/** `docket_get`: one resource's document, by id. */
	private get(db: Database, id: string) {
		for (const d of db.docs.values()) {
			const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(d.raw)?.[1];
			const meta = fm ? (parse(fm) as Record<string, any>) : undefined;
			if (meta?.id === id) return { content: [{ type: 'text', text: d.raw }], structuredContent: { ...meta, body: d.raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim(), revision: d.revision } };
		}
		return { isError: true, content: [{ type: 'text', text: `Nothing in this workspace is ${id.slice(0, 200)}.` }] };
	}

	/** The database's current ontology, as Docket Cloud's admin API reads it (tests). */
	ontologyOf(slug: string) {
		return this.dbs.get(slug)?.ontology;
	}

	private dbView(db: Database) {
		return { id: db.id, slug: db.slug, name: db.name, status: 'active', created_at: new Date().toISOString(), ontology_version: 1, owner_ref: db.ownerRef };
	}

	/**
	 * A plain word search over the documents (Docket Cloud's re-ranker and projections are not here):
	 * every word of the query that a resource's id, title, attributes or text holds counts.
	 */
	private search(db: Database, query: string, limit: number) {
		const words = query.toLowerCase().split(/[^a-z0-9_/.-]+/).filter((w) => w.length > 2 && !STOP.has(w));
		const scored: { id: string; type: string; title: string; path: string; score: number }[] = [];
		for (const [path, d] of db.docs) {
			const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(d.raw)?.[1];
			const meta = fm ? (parse(fm) as Record<string, any>) : undefined;
			if (!meta?.id) continue;
			const title = String(meta.title ?? meta.id).toLowerCase();
			const hay = `${String(meta.id).toLowerCase()} ${d.raw.toLowerCase()}`;
			let score = 0;
			for (const w of words) {
				if (title === w || String(meta.id).toLowerCase().endsWith(`.${w}`)) score += 6;
				else if (title.includes(w) || String(meta.id).toLowerCase().includes(w)) score += 3;
				else if (hay.includes(w)) score += 1;
			}
			if (score > 0) scored.push({ id: meta.id, type: meta.type, title: meta.title ?? meta.id, path, score });
		}
		const rank = (t: string) => ['service', 'api', 'repository'].indexOf(t) >>> 0;
		scored.sort((a, b) => b.score - a.score || rank(a.type) - rank(b.type) || a.id.localeCompare(b.id));
		const top = scored[0]?.score ?? 0;
		const matches = scored.filter((s) => s.score >= Math.max(1, top / 3)).slice(0, limit).map(({ score, ...m }) => ({ ...m, confidence: 0.8, foundBy: ['facts'], foundIn: ['facts'] }));
		return {
			content: [{ type: 'text', text: matches.length ? matches.map((m) => `- ${m.id} (${m.type}) ${m.title}`).join('\n') : 'Nothing in this workspace answers that.' }],
			structuredContent: { schema: 'docket-search.v1', query, matches, warnings: [] }
		};
	}
}

const STOP = new Set(['the', 'and', 'for', 'what', 'which', 'who', 'how', 'does', 'with', 'from', 'that', 'this', 'are', 'its', 'our', 'into', 'about', 'there', 'where', 'when', 'call', 'calls']);
