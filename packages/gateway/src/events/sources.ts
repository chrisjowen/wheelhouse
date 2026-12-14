// Event sources (docs/events.md): where a fleet's events come in. Each fleet has one capture address
// on the capture host, and each source is a path under it with a secret of its own. The secret is
// sealed here with a key only the gateway holds, shown once when it is made, and never again. A
// receipt says what came to a source and what was done with it, never a body or a header value.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import type { NormalEvent } from '../notify/model.js';
import type { Routed } from '../notify/notifications.js';

/** The presets a source is made from: Custom (signed), and GitHub (docs/notifications.md); Slack and Teams come next. */
export const PRESETS = {
	custom: {
		label: 'Custom (signed)',
		says: 'Anything that can sign a POST: a deploy script, a CI step, a bot of your own.',
		/** How the gateway checks it, as the source page says. */
		check: 'X-Fleetyard-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>, with t within 5 minutes. X-Fleetyard-Event-Id, when sent, is remembered for 24 hours.'
	},
	github: {
		label: 'GitHub',
		says: 'A repo’s or an organisation’s webhook: reviews asked for, PRs opened and merged, workflows failed, releases.',
		check: 'X-Hub-Signature-256: sha256=<hex HMAC-SHA256(secret, raw body)>, in constant time. X-GitHub-Delivery is remembered for 24 hours: GitHub sends no timestamp, so the delivery id alone stops a replay.'
	}
} as const;
export type Preset = keyof typeof PRESETS;
export const isPreset = (v: unknown): v is Preset => typeof v === 'string' && Object.hasOwn(PRESETS, v);

/**
 * What became of one delivery. `accepted`, `held_back` (not a kind the source accepts) and
 * `limited` (over a rate or quota) are answered 2xx, so senders don't switch the webhook off;
 * `bad_signature` (401) and `too_large` (413) are refused; `replay` is a delivery seen before (200);
 * `test` is one the source page's Send test made.
 */
export const OUTCOMES = ['accepted', 'held_back', 'limited', 'bad_signature', 'too_large', 'replay', 'test'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** What a source takes in: kinds, exact or a `prefix.*`. */
export interface Accept {
	kinds: string[];
}

/** A source's own limits, each within the gateway's ceiling (SOURCE_CEILINGS). */
export interface SourceLimits {
	/** Deliveries a minute, with bursts of up to 100. */
	per_minute: number;
	/** The most of the fleet's day quota this source may take, in percent. */
	day_share: number;
	/** The largest body it takes, in KiB. */
	max_kib: number;
}

export const SOURCE_CEILINGS: SourceLimits = { per_minute: 600, day_share: 50, max_kib: 1024 };
/** The most a source's deliveries may burst above its rate. */
export const BURST = 100;
/** How long a delivery id is remembered, to answer a replay. */
export const REPLAY_WINDOW_MS = 24 * 3_600_000;
/** How long the secret before a rotation keeps verifying. */
export const ROTATION_OVERLAP_MS = 24 * 3_600_000;
/** How far a signature's timestamp may be from now. */
export const SIGNATURE_SKEW_S = 5 * 60;

/** A kind as a sender names it, and the kinds a source accepts: dotted, lower-case words. */
const KIND = /^[a-z0-9][a-z0-9_-]{0,39}(?:\.[a-z0-9][a-z0-9_-]{0,39}){0,5}$/;
const KIND_PATTERN = /^(?:\*|[a-z0-9][a-z0-9_-]{0,39}(?:\.[a-z0-9][a-z0-9_-]{0,39}){0,5}(?:\.\*)?)$/;
export const isKindPattern = (v: unknown): v is string => typeof v === 'string' && v.length <= 120 && KIND_PATTERN.test(v);

/** A Custom (signed) sender's `kind`, as the fleet sees it: under `custom.`. Undefined for one that isn't a kind. */
export function customKind(v: unknown): string | undefined {
	if (typeof v !== 'string' || !KIND.test(v)) return undefined;
	const kind = v.startsWith('custom.') ? v : `custom.${v}`;
	return kind.length <= 120 && KIND.test(kind) ? kind : undefined;
}

/** A source's share of the fleet's day quota: never less than 1, once the fleet has one at all. */
export const daySharePortion = (perDay: number, daySharePercent: number): number => Math.max(1, Math.floor((perDay * daySharePercent) / 100));

/** Whether a kind is one of these: exact, a `prefix.*`, or `*`. */
export const kindAccepted = (patterns: readonly string[], kind: string) =>
	patterns.some((p) => p === '*' || p === kind || (p.endsWith('.*') && kind.startsWith(p.slice(0, -1))));

export interface EventSource {
	id: string;
	org_id: string;
	/** A team's own source (later); a fleet-wide one has none. */
	team_id: string | null;
	preset: Preset;
	name: string;
	/** Its path under the fleet's capture address: `<preset>-<id>`. */
	hook_path: string;
	accept: Accept;
	limits: SourceLimits;
	paused: boolean;
	created_by: string | null;
	created_at: number;
	/** Until when the secret before the last rotation still verifies; null when none does. */
	previous_until: number | null;
}

/** A source with its sealed secrets, for checking a delivery. Never leaves the gateway. */
export interface SealedSource extends EventSource {
	secret: string;
	previous_secret: string | null;
}

export interface Receipt {
	id: number;
	at: number;
	source_id: string;
	/** The sender's own id for the delivery, when it sent one. */
	delivery: string | null;
	kind: string;
	outcome: Outcome;
	bytes: number;
	/** How many ships it was queued for: none until events reach ships. */
	ships: number;
	/** An accepted (or sample) delivery's normalised event: named fields only, never its body (docs/notifications.md). */
	event: NormalEvent | null;
	/** What routing did with it: the rules that matched, the notifications made and who they reached. */
	routed: Routed | null;
}

/** An accepted delivery that reached nobody, as Fleetyard v1's Activity shows it. */
export interface UnroutedReceipt {
	id: number;
	at: number;
	source_id: string;
	source_name: string;
	kind: string;
}

/** A source as the Events page lists it: its last delivery and the last day's counts. */
export interface SourceSummary extends EventSource {
	last_at: number | null;
	accepted: number;
	held_back: number;
	refused: number;
	bad_signatures: number;
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** `n` random base32 characters: a fleet's capture id or a source's path id. */
export function randomId(n: number): string {
	const bytes = crypto.randomBytes(n);
	return [...bytes].map((b) => BASE32[b & 31]).join('');
}

/** A new source secret: 32 random bytes. */
export const newSecret = () => `whsec_${crypto.randomBytes(32).toString('base64url')}`;

/**
 * Seals source secrets for the database (AES-256-GCM, with a key from WHC_HOOKS_SEAL_KEY), each bound
 * to its source's id, so a sealed secret copied onto another source doesn't open.
 */
export class SecretBox {
	private key: Buffer;

	constructor(sealKey: string) {
		this.key = Buffer.from(crypto.hkdfSync('sha256', sealKey, 'wheelhouse-cloud', 'event source secret seal v1', 32));
	}

	seal(sourceId: string, secret: string): string {
		const iv = crypto.randomBytes(12);
		const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
		cipher.setAAD(Buffer.from(`event-source:${sourceId}`));
		const sealed = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
		return ['v1', iv, sealed, cipher.getAuthTag()].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
	}

	/** The secret a seal holds, or undefined when it can't be opened (another key, or another source's). */
	open(sourceId: string, sealed: string | null | undefined): string | undefined {
		const [v, iv, data, tag] = (sealed ?? '').split('.');
		if (v !== 'v1' || !iv || !data || !tag) return undefined;
		try {
			const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
			decipher.setAAD(Buffer.from(`event-source:${sourceId}`));
			decipher.setAuthTag(Buffer.from(tag, 'base64url'));
			return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
		} catch {
			return undefined;
		}
	}
}

/** A Custom (signed) delivery's signature header, for a body sent at `t` (Unix seconds). */
export function customSignature(secret: string, t: number, body: Buffer | string): string {
	return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex')}`;
}

/**
 * Checks a Custom (signed) delivery on its raw bytes: `ok` when a `v1` in the header is the HMAC of
 * one of the secrets, compared in constant time; `stale` when it is, but `t` is more than 5 minutes
 * from now (a replay, or a sender's clock far off).
 */
export function checkCustomSignature(header: string | undefined, body: Buffer, secrets: readonly string[], nowS: number): 'ok' | 'stale' | 'bad' {
	if (!header || header.length > 1024) return 'bad';
	let t: number | undefined;
	const sigs: Buffer[] = [];
	for (const part of header.split(',')) {
		const [k, v] = part.trim().split('=', 2);
		if (k === 't' && v && /^\d{1,12}$/.test(v)) t = Number(v);
		else if (k === 'v1' && v && /^[0-9a-f]{64}$/.test(v)) sigs.push(Buffer.from(v, 'hex'));
	}
	if (t === undefined || !sigs.length || sigs.length > 4) return 'bad';
	const match = secrets.some((secret) => {
		const want = crypto.createHmac('sha256', secret).update(`${t}.`).update(body).digest();
		return sigs.some((sig) => crypto.timingSafeEqual(sig, want));
	});
	if (!match) return 'bad';
	return Math.abs(nowS - t) > SIGNATURE_SKEW_S ? 'stale' : 'ok';
}

/** A sender's delivery id, when it is one fit to keep and show: short, printable, no spaces. */
export const deliveryId = (v: string | string[] | undefined): string | null => (typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v) ? v : null);

type SourceRow = Omit<SealedSource, 'accept' | 'limits'> & { accept: string; limits: string; deliver_to: string };

function parseJson(text: string): Record<string, unknown> {
	try {
		const v = JSON.parse(text);
		return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
	} catch {
		return {};
	}
}

/** What a source accepts, as stored: a source with nothing listed accepts every one of its preset's kinds. */
export function checkedAccept(v: unknown, preset: Preset): Accept {
	const kinds = Array.isArray((v as Accept | undefined)?.kinds) ? (v as Accept).kinds.filter(isKindPattern).slice(0, 50) : [];
	return { kinds: kinds.length ? [...new Set(kinds)] : [`${preset}.*`] };
}

/** A source's limits, as stored: each a whole number from 1 up to its ceiling, the ceiling where it isn't one. */
export function checkedLimits(v: unknown): SourceLimits {
	const o = (v ?? {}) as Record<string, unknown>;
	const one = (k: keyof SourceLimits) => {
		const n = o[k];
		return typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 ? Math.min(n, SOURCE_CEILINGS[k]) : SOURCE_CEILINGS[k];
	};
	return { per_minute: one('per_minute'), day_share: one('day_share'), max_kib: one('max_kib') };
}

function source(r: SourceRow): SealedSource {
	const { deliver_to: _deliverTo, ...rest } = r;
	const preset = isPreset(r.preset) ? r.preset : 'custom';
	return { ...rest, preset, accept: checkedAccept(parseJson(r.accept), preset), limits: checkedLimits(parseJson(r.limits)) };
}

/** A source without its secrets, safe for a page. */
export function unsealed(s: SealedSource): EventSource {
	const { secret: _secret, previous_secret: _previous, ...rest } = s;
	return rest;
}

export class EventStore {
	constructor(
		readonly db: Db,
		private box: SecretBox,
		readonly now: () => number = Date.now
	) {}

	/** A fleet's capture id, made the first time it is asked for. Safe to race: everyone gets the one kept. */
	async hookId(orgId: string): Promise<string> {
		for (let attempt = 0; attempt < 5; attempt++) {
			const row = (await this.db.query<{ hook_id: string | null }>('select hook_id from organizations where id = $1', [orgId]))[0];
			if (!row) throw new Error('no such fleet');
			if (row.hook_id) return row.hook_id;
			try {
				await this.db.query('update organizations set hook_id = $2 where id = $1 and hook_id is null', [orgId, randomId(10)]);
			} catch (err) {
				// Another fleet has it already: try another.
				if ((err as { code?: string }).code !== '23505') throw err;
			}
		}
		throw new Error('could not make a capture id');
	}

	/** Makes a source; its secret is returned this once and never again. */
	async create(orgId: string, s: { preset: Preset; name: string; accept: Accept; limits: SourceLimits; createdBy: string }): Promise<{ source: EventSource; secret: string }> {
		const id = crypto.randomUUID();
		const secret = newSecret();
		const rows = await this.db.query<SourceRow>(
			`insert into event_sources (id, org_id, preset, name, hook_path, secret, accept, limits, deliver_to, created_by, created_at)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
			[id, orgId, s.preset, s.name, `${s.preset}-${randomId(12)}`, this.box.seal(id, secret), JSON.stringify(s.accept), JSON.stringify(s.limits), JSON.stringify({ audience: 'fleet' }), s.createdBy, this.now()]
		);
		return { source: unsealed(source(rows[0]!)), secret };
	}

	async count(orgId: string): Promise<number> {
		return Number((await this.db.query<{ n: number }>('select count(*)::int as n from event_sources where org_id = $1', [orgId]))[0]!.n);
	}

	async get(orgId: string, id: string): Promise<EventSource | undefined> {
		const row = (await this.db.query<SourceRow>('select * from event_sources where org_id = $1 and id = $2', [orgId, id]))[0];
		return row && unsealed(source(row));
	}

	/** The source at a path under a capture address, with its sealed secrets. */
	async byPath(hookId: string, hookPath: string): Promise<SealedSource | undefined> {
		const row = (
			await this.db.query<SourceRow>(
				'select s.* from event_sources s join organizations o on o.id = s.org_id where o.hook_id = $1 and s.hook_path = $2',
				[hookId, hookPath]
			)
		)[0];
		return row && source(row);
	}

	/** The secrets a delivery to this source may be signed with: its own, and the one before it while that still verifies. */
	secrets(s: SealedSource): string[] {
		const current = this.box.open(s.id, s.secret);
		const previous = s.previous_until && s.previous_until > this.now() ? this.box.open(s.id, s.previous_secret) : undefined;
		return [current, previous].filter((v): v is string => !!v);
	}

	/** The source's current secret, for the source page's Send test (it never shows it). */
	async currentSecret(orgId: string, id: string): Promise<string | undefined> {
		const row = (await this.db.query<SourceRow>('select * from event_sources where org_id = $1 and id = $2', [orgId, id]))[0];
		return row && this.box.open(id, row.secret);
	}

	/** Every source of a fleet, with its last delivery and the last 24 hours' counts. */
	async list(orgId: string): Promise<SourceSummary[]> {
		const rows = await this.db.query<SourceRow & { last_at: number | null; accepted: number; held_back: number; refused: number; bad_signatures: number }>(
			`select s.*, r.last_at, coalesce(r.accepted, 0)::int as accepted, coalesce(r.held_back, 0)::int as held_back,
				coalesce(r.refused, 0)::int as refused, coalesce(r.bad_signatures, 0)::int as bad_signatures
			 from event_sources s left join (
				select source_id, max(at) as last_at,
					count(*) filter (where outcome = 'accepted' and at >= $2) as accepted,
					count(*) filter (where outcome in ('held_back', 'limited') and at >= $2) as held_back,
					count(*) filter (where outcome in ('bad_signature', 'too_large') and at >= $2) as refused,
					count(*) filter (where outcome = 'bad_signature' and at >= $2) as bad_signatures
				from event_receipts where org_id = $1 group by source_id
			 ) r on r.source_id = s.id
			 where s.org_id = $1 order by s.created_at, s.id`,
			[orgId, this.now() - 24 * 3_600_000]
		);
		return rows.map((r) => ({ ...unsealed(source(r)), last_at: r.last_at, accepted: r.accepted, held_back: r.held_back, refused: r.refused, bad_signatures: r.bad_signatures }));
	}

	/**
	 * A new secret for a source, returned this once; the one before keeps verifying for 24 hours. Only
	 * one previous secret is kept, so calling this again before those 24 hours pass drops it at once
	 * instead; the route layer asks an admin to confirm that first (docs/events.md, "Secrets").
	 */
	async rotate(orgId: string, id: string): Promise<string | undefined> {
		const secret = newSecret();
		const rows = await this.db.query<{ id: string }>(
			'update event_sources set previous_secret = secret, previous_until = $3, secret = $4 where org_id = $1 and id = $2 returning id',
			[orgId, id, this.now() + ROTATION_OVERLAP_MS, this.box.seal(id, secret)]
		);
		return rows.length ? secret : undefined;
	}

	async setPaused(orgId: string, id: string, paused: boolean): Promise<boolean> {
		return (await this.db.query('update event_sources set paused = $3 where org_id = $1 and id = $2 returning id', [orgId, id, paused])).length > 0;
	}

	async update(orgId: string, id: string, change: { name?: string; accept?: Accept; limits?: SourceLimits }): Promise<boolean> {
		const rows = await this.db.query(
			`update event_sources set name = coalesce($3, name), accept = coalesce($4, accept), limits = coalesce($5, limits)
			 where org_id = $1 and id = $2 returning id`,
			[orgId, id, change.name ?? null, change.accept ? JSON.stringify(change.accept) : null, change.limits ? JSON.stringify(change.limits) : null]
		);
		return rows.length > 0;
	}

	/** Deletes a source and its receipts: its path answers 404 from now on. */
	async remove(orgId: string, id: string): Promise<boolean> {
		return (await this.db.query('delete from event_sources where org_id = $1 and id = $2 returning id', [orgId, id])).length > 0;
	}

	async addReceipt(
		s: Pick<EventSource, 'id' | 'org_id'>,
		r: { delivery: string | null; kind: string; outcome: Outcome; bytes: number; event?: NormalEvent; routed?: Routed }
	): Promise<number> {
		const rows = await this.db.query<{ id: number }>(
			'insert into event_receipts (at, org_id, source_id, delivery, kind, outcome, bytes, ships, event, routed) values ($1,$2,$3,$4,$5,$6,$7,0,$8::jsonb,$9::jsonb) returning id',
			[this.now(), s.org_id, s.id, r.delivery, r.kind, r.outcome, r.bytes, r.event ? JSON.stringify(r.event) : null, r.routed ? JSON.stringify(r.routed) : null]
		);
		return rows[0]!.id;
	}

	/** A source's receipts, newest first, no older than `retentionDays` (null for no limit). */
	receipts(sourceId: string, retentionDays: number | null, limit = 100): Promise<Receipt[]> {
		const since = retentionDays === null ? 0 : this.now() - retentionDays * 86_400_000;
		return this.db.query<Receipt>(
			'select id, at, source_id, delivery, kind, outcome, bytes, ships, event, routed from event_receipts where source_id = $1 and at >= $2 order by at desc, id desc limit $3',
			[sourceId, since, limit]
		);
	}

	/** One of a source's receipts. */
	async receipt(sourceId: string, id: number): Promise<Receipt | undefined> {
		return (await this.db.query<Receipt>('select id, at, source_id, delivery, kind, outcome, bytes, ships, event, routed from event_receipts where source_id = $1 and id = $2', [sourceId, id]))[0];
	}

	/**
	 * A fleet's accepted deliveries that reached nobody (no rule matched, or the rule that did found no
	 * one): Fleetyard v1's Activity shows these too (docs/notifications.md, "events no rule matches show
	 * in Activity only"), newest first, no older than `since`.
	 */
	unrouted(orgId: string, since: number, limit: number): Promise<UnroutedReceipt[]> {
		return this.db.query<UnroutedReceipt>(
			`select r.id, r.at, r.source_id, s.name as source_name, r.kind from event_receipts r join event_sources s on s.id = r.source_id
			 where r.org_id = $1 and r.outcome = 'accepted' and r.at >= $2 and coalesce((r.routed->>'notified')::int, 0) = 0
			 order by r.at desc, r.id desc limit $3`,
			[orgId, since, limit]
		);
	}

	/** How many of a fleet's accepted deliveries reached nobody, no older than `since`. */
	async unroutedCount(orgId: string, since: number): Promise<number> {
		const rows = await this.db.query<{ n: number }>(
			"select count(*)::int as n from event_receipts where org_id = $1 and outcome = 'accepted' and at >= $2 and coalesce((routed->>'notified')::int, 0) = 0",
			[orgId, since]
		);
		return Number(rows[0]!.n);
	}

	/** Whether GitHub's ping has reached this source: its webhook is connected. */
	async pinged(sourceId: string): Promise<number | null> {
		return (await this.db.query<{ at: number }>("select at from event_receipts where source_id = $1 and kind = 'github.ping' order by at desc limit 1", [sourceId]))[0]?.at ?? null;
	}

	/** Whether this source took a delivery with this id in the last 24 hours. */
	async seen(sourceId: string, delivery: string): Promise<boolean> {
		const rows = await this.db.query(
			"select 1 from event_receipts where source_id = $1 and delivery = $2 and at >= $3 and outcome in ('accepted', 'held_back', 'limited', 'test') limit 1",
			[sourceId, delivery, this.now() - REPLAY_WINDOW_MS]
		);
		return rows.length > 0;
	}

	/** Events a fleet, or one of its sources, accepted since a time. */
	async acceptedSince(orgId: string, since: number, sourceId?: string): Promise<number> {
		const rows = await this.db.query<{ n: number }>(
			"select count(*)::int as n from event_receipts where org_id = $1 and at >= $2 and outcome = 'accepted' and ($3::uuid is null or source_id = $3)",
			[orgId, since, sourceId ?? null]
		);
		return Number(rows[0]!.n);
	}

	/** Drops each fleet's receipts older than its own retention_days, and secrets whose rotation overlap is over. */
	async sweep(retentionDays: (orgId: string) => Promise<number | null>): Promise<void> {
		const now = this.now();
		const orgs = await this.db.query<{ org_id: string }>('select distinct org_id from event_receipts');
		for (const { org_id } of orgs) {
			const days = await retentionDays(org_id);
			if (days !== null) await this.db.query('delete from event_receipts where org_id = $1 and at < $2', [org_id, now - days * 86_400_000]);
		}
		await this.db.query('update event_sources set previous_secret = null, previous_until = null where previous_until is not null and previous_until <= $1', [now]);
	}
}
