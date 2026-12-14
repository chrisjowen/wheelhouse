// The capture host (docs/events.md, "The capture host"): where events come in. It is a host of its
// own, sets no cookies, serves no HTML and answers POST alone, at a source's path under a fleet's
// capture address. Every delivery is checked on its raw bytes before anything reads it: its size,
// then its signature (as its preset signs: Custom or GitHub), then that it isn't a replay. Then the
// source's accept rules, its rate and the fleet's day quota. Each delivery leaves a receipt. An accepted
// one is cut down to a small normalised event, which the source's rules route to the fleet's people as
// notifications (docs/notifications.md); the rest of what it carried is dropped.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Entitlements } from '../entitlements/service.js';
import type { Entitlement } from '../entitlements/resolve.js';
import type { NormalEvent } from '../notify/model.js';
import type { Notifications, Routed } from '../notify/notifications.js';
import type { Plan } from '../notify/rules.js';
import { looksSecret } from '../teams/facts.js';
import { checkGithubSignature, githubKind, githubSample, githubSignature, normaliseGithub, type SampleCast } from './github.js';
import {
	BURST,
	checkCustomSignature,
	customKind,
	customSignature,
	daySharePortion,
	deliveryId,
	kindAccepted,
	randomId,
	type EventSource,
	type EventStore,
	type Outcome
} from './sources.js';

/** A source's path under a fleet's capture address: `/f/<capture id>/<preset>-<source path id>`. */
const PATH = /^\/f\/([a-z2-7]{10})\/([a-z]{1,20}-[a-z2-7]{12})$/;

const HEADERS = {
	'content-type': 'application/json',
	'cache-control': 'no-store',
	'x-content-type-options': 'nosniff',
	'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
	'referrer-policy': 'no-referrer'
};

/** What the sender is told for each outcome: 2xx for everything it shouldn't retry or switch off. */
const STATUS: Record<Outcome, number> = { accepted: 202, held_back: 202, limited: 202, test: 202, replay: 200, bad_signature: 401, too_large: 413 };

/** A token bucket: `rate` a minute, up to `burst` at once. */
interface Bucket {
	tokens: number;
	at: number;
}

/** The headers a delivery is checked by, as its preset names them. */
export interface DeliveryHeaders {
	signature?: string;
	eventId?: string;
	/** GitHub's `X-GitHub-Event`. */
	event?: string;
}

/** What came of one delivery: its outcome, and for one taken in, its normalised event and where it went. */
export interface Delivered {
	outcome: Outcome;
	event?: NormalEvent;
	plan?: Plan;
	routed?: Routed;
}

/** Runs each key's callbacks one after another, so two deliveries (or two comms appends) to the same fleet never interleave. */
export class KeyedQueue {
	private tail = new Map<string, Promise<void>>();

	run<T>(key: string, fn: () => Promise<T>): Promise<T> {
		const prior = this.tail.get(key) ?? Promise.resolve();
		const result = prior.then(fn);
		const settled = result.then(
			() => undefined,
			() => undefined
		);
		this.tail.set(key, settled);
		void settled.then(() => {
			if (this.tail.get(key) === settled) this.tail.delete(key);
		});
		return result;
	}
}

export class Capture {
	/** Deliveries each source may still take now, and refusals it may still record (receipts of each are capped at its rate). */
	private buckets = new Map<string, Bucket>();
	/** Serializes a fleet's replay and quota checks with recording their receipt, so concurrent deliveries can't race past either. */
	private queue = new KeyedQueue();
	/** Routes an accepted delivery's event to the fleet's people (src/notify/notifications.ts); without it, it is counted and dropped. */
	router?: Pick<Notifications, 'fromSource'>;

	constructor(
		private events: EventStore,
		private entitlements: Entitlements
	) {}

	private reply(res: ServerResponse, status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) {
		res.writeHead(status, { ...HEADERS, ...extra });
		res.end(JSON.stringify(body));
	}

	/** Takes one from a source's bucket; false when it is empty. */
	private allow(key: string, perMinute: number): boolean {
		const now = this.events.now();
		const burst = Math.min(BURST, perMinute);
		const b = this.buckets.get(key) ?? { tokens: burst, at: now };
		b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 60_000) * perMinute);
		b.at = now;
		this.buckets.set(key, b);
		if (b.tokens < 1) return false;
		b.tokens -= 1;
		return true;
	}

	/** Forgets buckets that have filled up again, so the map holds only sources busy in the last minute. */
	sweep(): void {
		const now = this.events.now();
		for (const [k, b] of this.buckets) if (now - b.at > 60_000) this.buckets.delete(k);
	}

	/** Answers one request to the capture host. */
	async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
		const m = PATH.exec(path);
		if (!m) return this.reply(res, 404, { error: 'not_found' });
		if (req.method !== 'POST') return this.reply(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
		const sealed = await this.events.byPath(m[1]!, m[2]!);
		if (!sealed) return this.reply(res, 404, { error: 'not_found' });
		const entitled = await this.entitlements.of(sealed.org_id);
		// Paused, or events off for its fleet: taken and dropped, so the sender doesn't switch it off.
		if (sealed.paused || !entitled.events.on) return this.reply(res, 202, { ok: true });

		const max = sealed.limits.max_kib * 1024;
		const declared = Number(req.headers['content-length'] ?? 0);
		const body = declared > max ? undefined : await readCapped(req, max);
		if (!body) {
			const bytes = Number.isSafeInteger(declared) && declared > max ? declared : max + 1;
			await this.refused(sealed, 'too_large', bytes);
			return this.reply(res, 413, { error: 'too_large', max_bytes: max }, { connection: 'close' });
		}
		const h: DeliveryHeaders =
			sealed.preset === 'github'
				? { signature: header(req, 'x-hub-signature-256'), eventId: header(req, 'x-github-delivery'), event: header(req, 'x-github-event') }
				: { signature: header(req, 'x-fleetyard-signature'), eventId: header(req, 'x-fleetyard-event-id') };
		const { outcome } = await this.take(sealed, this.events.secrets(sealed), h, body, { events: entitled.events });
		if (outcome === 'bad_signature') return this.reply(res, 401, { error: 'bad_signature' });
		this.reply(res, STATUS[outcome], { ok: true, outcome });
	}

	/** A refusal's receipt, as many as the source's rate a minute: a flood of bad deliveries can't fill the table. */
	private async refused(s: EventSource, outcome: 'bad_signature' | 'too_large', bytes: number): Promise<void> {
		if (this.allow(`refused:${s.id}`, s.limits.per_minute)) await this.events.addReceipt(s, { delivery: null, kind: '', outcome, bytes });
	}

	/**
	 * Checks one delivery to a source and writes its receipt. `test` marks one the source page's Send
	 * test made: checked the same way, then recorded as a test, never counted against a limit.
	 */
	async deliver(
		s: EventSource,
		secrets: string[],
		signature: string | undefined,
		eventId: string | undefined,
		body: Buffer,
		test = false,
		events?: Entitlement<'events'>
	): Promise<Outcome> {
		return (await this.take(s, secrets, { signature, eventId }, body, { test, events })).outcome;
	}

	/**
	 * Checks one delivery as its preset signs it, then records it. `test` marks one the source page made
	 * (Send a test, Send a sample event): planned against the rules but sent to nobody, but `tester` when
	 * they asked to have it themselves.
	 */
	async take(s: EventSource, secrets: string[], h: DeliveryHeaders, body: Buffer, o: { test?: boolean; events?: Entitlement<'events'>; tester?: string } = {}): Promise<Delivered> {
		const bytes = body.length;
		const check = s.preset === 'github' ? checkGithubSignature(h.signature, body, secrets) : checkCustomSignature(h.signature, body, secrets, Math.floor(this.events.now() / 1000));
		if (check === 'bad') {
			await this.refused(s, 'bad_signature', bytes);
			return { outcome: 'bad_signature' };
		}
		return this.queue.run(s.org_id, () => this.record(s, check, h, body, bytes, o));
	}

	/**
	 * The replay and quota checks, and the receipt that records their outcome: run one at a time per
	 * fleet (via `queue`), so a burst of concurrent deliveries can't all read the same count or the
	 * same delivery id as not-yet-seen before any of them writes its receipt. An accepted delivery's
	 * event is routed before its receipt is written, so the receipt says where it went.
	 */
	private async record(s: EventSource, check: 'ok' | 'stale', h: DeliveryHeaders, body: Buffer, bytes: number, o: { test?: boolean; events?: Entitlement<'events'>; tester?: string }): Promise<Delivered> {
		const delivery = deliveryId(h.eventId);
		const done = async (outcome: Outcome, kind = '', event?: NormalEvent): Promise<Delivered> => {
			let routed: { plan: Plan; routed: Routed } | undefined;
			if (event && this.router && (outcome === 'accepted' || (outcome === 'test' && kind !== 'github.ping'))) {
				try {
					routed = await this.router.fromSource(s, event, { test: outcome === 'test', tester: o.tester });
				} catch (err) {
					console.error('events: routing:', (err as Error).message);
				}
			}
			await this.events.addReceipt(s, { delivery, kind, outcome, bytes, event, routed: routed?.routed });
			return { outcome, event, plan: routed?.plan, routed: routed?.routed };
		};
		if (check === 'stale' || (delivery && (await this.events.seen(s.id, delivery)))) return done('replay');

		let payload: Record<string, unknown> | undefined;
		try {
			const v = JSON.parse(body.toString('utf8')) as unknown;
			payload = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
		} catch {
			payload = undefined;
		}
		const kind = s.preset === 'github' ? githubKind(h.event, payload) : customKind(payload?.kind);
		const event = kind && payload ? this.normalise(s, kind, delivery, payload) : undefined;
		// GitHub's ping, when its webhook is added: the source is connected, and nothing is routed.
		if (kind === 'github.ping') return done('test', kind, event);
		if (o.test) return done('test', kind ?? '', event);
		if (!kind || !kindAccepted(s.accept.kinds, kind)) return done('held_back', kind ?? '');
		if (!this.allow(s.id, s.limits.per_minute)) return done('limited', kind);
		const perDay = (o.events ?? (await this.entitlements.of(s.org_id)).events).limits.events_per_day;
		if (perDay !== null) {
			const now = this.events.now();
			const day = now - (now % 86_400_000);
			if ((await this.events.acceptedSince(s.org_id, day)) >= perDay) return done('limited', kind);
			if ((await this.events.acceptedSince(s.org_id, day, s.id)) >= daySharePortion(perDay, s.limits.day_share)) return done('limited', kind);
		}
		return done('accepted', kind, event);
	}

	/** A delivery cut down to its normalised event: named fields only, each short and none like a secret. */
	private normalise(s: EventSource, kind: string, delivery: string | null, payload: Record<string, unknown>): NormalEvent {
		const base = { id: delivery ?? randomId(12), kind, at: this.events.now(), source: { id: s.id, name: s.name, preset: s.preset } };
		if (s.preset === 'github') return { ...base, ...normaliseGithub(kind, payload) };
		const title = typeof payload.title === 'string' ? payload.title.trim().replace(/\s+/g, ' ').slice(0, 200) : '';
		return { ...base, actor: {}, body: title && !looksSecret(title) ? { title } : {} };
	}

	/** The source page's Send test: a delivery signed with the source's own secret, recorded as a test. For GitHub, its ping. */
	async sendTest(orgId: string, id: string): Promise<Outcome | undefined> {
		const [s, secret] = await Promise.all([this.events.get(orgId, id), this.events.currentSecret(orgId, id)]);
		if (!s || !secret) return undefined;
		if (s.preset === 'github') return (await this.sendSample(orgId, id, 'github.ping', { repo: 'example/repo', author: 'octocat', reviewer: 'octocat' }))?.outcome;
		const body = Buffer.from(JSON.stringify({ kind: 'test', title: 'A test from Fleetyard' }));
		const t = Math.floor(this.events.now() / 1000);
		return this.deliver(s, [secret], customSignature(secret, t, body), `test-${randomId(12)}`, body, true);
	}

	/**
	 * Send a sample event (docs/notifications.md, "Send a sample event"): a canned delivery of one kind,
	 * signed with the source's own secret, through the real path: signature, normalising, rules and
	 * routing. Its receipt is a test, it counts against no limit, and it reaches nobody but `tester`,
	 * when given, as a test notification.
	 */
	async sendSample(orgId: string, id: string, kind: string, cast: SampleCast, tester?: string): Promise<Delivered | undefined> {
		const [s, secret] = await Promise.all([this.events.get(orgId, id), this.events.currentSecret(orgId, id)]);
		if (!s || !secret) return undefined;
		const delivery = `sample-${randomId(12)}`;
		if (s.preset === 'github') {
			const sample = githubSample(kind, cast);
			if (!sample) return undefined;
			const body = Buffer.from(JSON.stringify(sample.payload));
			return this.take(s, [secret], { signature: githubSignature(secret, body), eventId: delivery, event: sample.event }, body, { test: true, tester });
		}
		const body = Buffer.from(JSON.stringify({ kind: kind.replace(/^custom\./, ''), title: 'A sample from Fleetyard' }));
		const t = Math.floor(this.events.now() / 1000);
		return this.take(s, [secret], { signature: customSignature(secret, t, body), eventId: delivery }, body, { test: true, tester });
	}
}

const header = (req: IncomingMessage, name: string): string | undefined => {
	const v = req.headers[name];
	return typeof v === 'string' ? v : undefined;
};

/**
 * The request's body, or undefined once it passes `max` bytes: reading stops there, with the socket
 * left open for the 413 (sent with `connection: close`).
 */
function readCapped(req: IncomingMessage, max: number): Promise<Buffer | undefined> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let n = 0;
		const onData = (chunk: Buffer) => {
			n += chunk.length;
			if (n <= max) return void chunks.push(chunk);
			req.off('data', onData).off('end', onEnd).pause();
			resolve(undefined);
		};
		const onEnd = () => resolve(Buffer.concat(chunks));
		req.on('data', onData).on('end', onEnd).once('error', reject);
	});
}
