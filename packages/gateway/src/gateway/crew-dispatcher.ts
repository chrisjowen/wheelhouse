import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { GATEWAY_SPI_VERSION, type GatewayHttpAdapter, type StoragePort } from './spi.js';
import type { GatewayModule } from './modules.js';

export interface CrewTargetConfig {
	id: string;
	transport: 'ssh' | 'gateway';
	endpoint: string;
	capacity: number;
	hostKey?: string;
}

export interface CrewDispatcherOptions {
	apiToken: string;
	targets: readonly CrewTargetConfig[];
	leaseDurationMs?: number;
	now?: () => number;
	id?: () => string;
}

export interface WorkerConnection {
	transport: 'ssh' | 'gateway';
	endpoint: string;
	targetId: string;
	hostKey?: string;
}

interface LeaseRow {
	lease_id: string;
	idempotency_key: string;
	worker_id: string;
	target_id: string;
	connection: string;
	created_at: number;
	expires_at: number;
	released_at: number | null;
}

const TABLE = 'gateway_crew_leases';
const BODY_LIMIT = 16 * 1024;

/**
 * Gateway-side, single-worker lease API. Target selection and provider credentials remain behind
 * config; callers receive a connection, never an arbitrary shell or command-execution surface.
 */
export class CrewDispatcherModule implements GatewayModule, GatewayHttpAdapter {
	readonly id = 'crew-dispatcher' as const;
	readonly spiVersion = GATEWAY_SPI_VERSION;
	readonly state = 'ready' as const;
	readonly description = 'Authenticated, idempotent worker-slot leases and target connections.';
	private readonly targets: readonly CrewTargetConfig[];
	private readonly digest: Buffer;
	private readonly now: () => number;
	private readonly idFactory: () => string;
	private readonly leaseDurationMs: number;
	private started = false;
	private serial: Promise<void> = Promise.resolve();

	constructor(private readonly storage: StoragePort, options: CrewDispatcherOptions) {
		if (typeof options.apiToken !== 'string' || options.apiToken.length < 32) throw new Error('Crew Dispatcher API token must contain at least 32 characters');
		this.digest = crypto.createHash('sha256').update(options.apiToken).digest();
		this.targets = options.targets.map((target) => validateTarget(target));
		if (!this.targets.length) throw new Error('Crew Dispatcher needs at least one configured target');
		if (new Set(this.targets.map((target) => target.id)).size !== this.targets.length) throw new Error('Crew Dispatcher target ids must be unique');
		this.now = options.now ?? Date.now;
		this.idFactory = options.id ?? crypto.randomUUID;
		this.leaseDurationMs = options.leaseDurationMs ?? 60 * 60 * 1000;
		if (!Number.isInteger(this.leaseDurationMs) || this.leaseDurationMs < 60_000 || this.leaseDurationMs > 7 * 24 * 60 * 60 * 1000) {
			throw new Error('Crew Dispatcher leaseDurationMs must be between one minute and seven days');
		}
	}

	async start(): Promise<void> {
		await this.storage.exec(`
			create table if not exists ${TABLE} (
				lease_id text primary key,
				idempotency_key text not null unique,
				worker_id text not null,
				target_id text not null,
				connection text not null,
				created_at bigint not null,
				expires_at bigint,
				released_at bigint
			);
			alter table ${TABLE} add column if not exists expires_at bigint;
			create index if not exists gateway_crew_leases_active on ${TABLE}(target_id, released_at, expires_at);
		`);
		this.started = true;
	}

	async handleRequest(req: IncomingMessage, res: ServerResponse, _ip: string, path: string): Promise<boolean> {
		if (!path.startsWith('/v1/crew/leases')) return false;
		if (!this.started) return this.respond(res, 503, { error: 'dispatcher_unavailable' });
		if (path === '/v1/crew/leases' && req.method === 'POST') {
			if (!this.authorized(req)) return this.respond(res, 401, { error: 'unauthorized' });
			return this.exclusive(async () => this.createLease(req, res));
		}
		const match = /^\/v1\/crew\/leases\/([a-f0-9-]{36})(\/renew)?$/.exec(path);
		if (!match || (match[2] ? req.method !== 'POST' : req.method !== 'GET' && req.method !== 'DELETE')) return false;
		if (!this.authorized(req)) return this.respond(res, 401, { error: 'unauthorized' });
		if (req.method === 'GET') return this.getLease(match[1]!, res);
		if (match[2]) return this.exclusive(async () => this.renewLease(match[1]!, res));
		return this.exclusive(async () => this.releaseLease(match[1]!, res));
	}

	private async createLease(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
		let body: unknown;
		try {
			body = await readJson(req);
		} catch (error) {
			return this.respond(res, error instanceof PayloadTooLarge ? 413 : 400, { error: error instanceof PayloadTooLarge ? 'payload_too_large' : 'invalid_json' });
		}
		if (!body || typeof body !== 'object' || Array.isArray(body)) return this.respond(res, 400, { error: 'invalid_request' });
		const { workerId, targetId } = body as { workerId?: unknown; targetId?: unknown };
		if (typeof workerId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(workerId)) return this.respond(res, 400, { error: 'invalid_worker_id' });
		if (targetId !== undefined && (typeof targetId !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(targetId))) return this.respond(res, 400, { error: 'invalid_target_id' });
		const idempotencyKey = req.headers['idempotency-key'];
		if (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(idempotencyKey)) {
			return this.respond(res, 400, { error: 'idempotency_key_required' });
		}

		const existing = (await this.storage.query<LeaseRow>(`select * from ${TABLE} where idempotency_key = $1`, [idempotencyKey]))[0];
		if (existing) {
			if (existing.worker_id !== workerId || (targetId !== undefined && existing.target_id !== targetId)) return this.respond(res, 409, { error: 'idempotency_key_conflict' });
			if (existing.released_at !== null) return this.respond(res, 409, { error: 'lease_already_released' });
			if (Number(existing.expires_at ?? existing.created_at + this.leaseDurationMs) <= this.now()) return this.respond(res, 410, { error: 'lease_expired' });
			return this.respond(res, 200, leaseJson(existing, this.leaseDurationMs));
		}

		const candidates = this.targets.filter((target) => targetId === undefined || target.id === targetId);
		for (const target of candidates) {
			const counts = await this.storage.query<{ active: number | string }>(
				`select count(*) as active from ${TABLE} where target_id = $1 and released_at is null and coalesce(expires_at, created_at + $2) > $3`,
				[target.id, this.leaseDurationMs, this.now()]
			);
			if (Number(counts[0]?.active ?? 0) >= target.capacity) continue;
			const connection: WorkerConnection = {
				transport: target.transport,
				endpoint: target.endpoint,
				targetId: target.id,
				...(target.hostKey ? { hostKey: target.hostKey } : {})
			};
			const row: LeaseRow = {
				lease_id: this.idFactory(),
				idempotency_key: idempotencyKey,
				worker_id: workerId,
				target_id: target.id,
				connection: JSON.stringify(connection),
				created_at: this.now(),
				expires_at: this.now() + this.leaseDurationMs,
				released_at: null
			};
			await this.storage.query(
				`insert into ${TABLE} (lease_id, idempotency_key, worker_id, target_id, connection, created_at, expires_at, released_at) values ($1, $2, $3, $4, $5, $6, $7, null)`,
				[row.lease_id, row.idempotency_key, row.worker_id, row.target_id, row.connection, row.created_at, row.expires_at]
			);
			return this.respond(res, 201, leaseJson(row, this.leaseDurationMs));
		}
		if (targetId !== undefined && !this.targets.some((target) => target.id === targetId)) return this.respond(res, 404, { error: 'target_not_found' });
		return this.respond(res, 409, { error: 'no_worker_slots_available' });
	}

	private async getLease(id: string, res: ServerResponse): Promise<boolean> {
		const row = (await this.storage.query<LeaseRow>(`select * from ${TABLE} where lease_id = $1`, [id]))[0];
		if (!row) return this.respond(res, 404, { error: 'lease_not_found' });
		if (row.released_at !== null) return this.respond(res, 410, { ...leaseJson(row, this.leaseDurationMs), state: 'released' });
		if (Number(row.expires_at ?? row.created_at + this.leaseDurationMs) <= this.now()) return this.respond(res, 410, { ...leaseJson(row, this.leaseDurationMs), state: 'expired' });
		return this.respond(res, 200, { ...leaseJson(row, this.leaseDurationMs), state: 'active' });
	}

	private async renewLease(id: string, res: ServerResponse): Promise<boolean> {
		const row = (await this.storage.query<LeaseRow>(`select * from ${TABLE} where lease_id = $1`, [id]))[0];
		if (!row) return this.respond(res, 404, { error: 'lease_not_found' });
		if (row.released_at !== null || Number(row.expires_at ?? row.created_at + this.leaseDurationMs) <= this.now()) return this.respond(res, 410, { error: 'lease_not_active' });
		const expiresAt = this.now() + this.leaseDurationMs;
		await this.storage.query(`update ${TABLE} set expires_at = $1 where lease_id = $2 and released_at is null`, [expiresAt, id]);
		return this.respond(res, 200, { leaseId: id, state: 'active', expiresAt });
	}

	private async releaseLease(id: string, res: ServerResponse): Promise<boolean> {
		const row = (await this.storage.query<LeaseRow>(`select * from ${TABLE} where lease_id = $1`, [id]))[0];
		if (!row) return this.respond(res, 404, { error: 'lease_not_found' });
		if (row.released_at === null) await this.storage.query(`update ${TABLE} set released_at = $1 where lease_id = $2 and released_at is null`, [this.now(), id]);
		return this.respond(res, 200, { leaseId: id, state: 'released' });
	}

	private authorized(req: IncomingMessage): boolean {
		const match = /^Bearer ([^\s]+)$/.exec(String(req.headers.authorization ?? ''));
		const actual = crypto.createHash('sha256').update(match?.[1] ?? '').digest();
		return crypto.timingSafeEqual(this.digest, actual) && !!match;
	}

	private respond(res: ServerResponse, status: number, body: unknown): true {
		res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
		res.end(JSON.stringify(body));
		return true;
	}

	private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
		const previous = this.serial;
		let unlock!: () => void;
		this.serial = new Promise<void>((resolve) => (unlock = resolve));
		await previous;
		try {
			return await fn();
		} finally {
			unlock();
		}
	}
}

function validateTarget(target: CrewTargetConfig): CrewTargetConfig {
	if (!target || !/^[a-z][a-z0-9-]{0,62}$/.test(target.id)) throw new Error('Crew Dispatcher target id must be a lowercase DNS label');
	if (target.transport !== 'ssh' && target.transport !== 'gateway') throw new Error(`Crew Dispatcher target ${target.id} has an unsupported transport`);
	if (!Number.isInteger(target.capacity) || target.capacity < 1 || target.capacity > 10_000) throw new Error(`Crew Dispatcher target ${target.id} capacity must be an integer from 1 to 10000`);
	let endpoint: URL;
	try {
		endpoint = new URL(target.endpoint);
	} catch {
		throw new Error(`Crew Dispatcher target ${target.id} endpoint must be a URL`);
	}
	const allowed = target.transport === 'ssh' ? endpoint.protocol === 'ssh:' : endpoint.protocol === 'wss:' || endpoint.protocol === 'https:';
	if (!allowed || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error(`Crew Dispatcher target ${target.id} endpoint must use ${target.transport === 'ssh' ? 'ssh' : 'wss or https'} without embedded credentials`);
	if (target.hostKey !== undefined && (typeof target.hostKey !== 'string' || target.hostKey.length > 512 || /[\r\n]/.test(target.hostKey))) throw new Error(`Crew Dispatcher target ${target.id} hostKey is invalid`);
	return { ...target };
}

function leaseJson(row: LeaseRow, leaseDurationMs: number) {
	return {
		leaseId: row.lease_id,
		workerId: row.worker_id,
		targetId: row.target_id,
		connection: JSON.parse(row.connection) as WorkerConnection,
		createdAt: Number(row.created_at),
		expiresAt: Number(row.expires_at ?? row.created_at + leaseDurationMs)
	};
}

async function readJson(req: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += bytes.length;
		if (size > BODY_LIMIT) throw new PayloadTooLarge();
		chunks.push(bytes);
	}
	return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

class PayloadTooLarge extends Error {}
