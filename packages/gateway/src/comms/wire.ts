// Fleet comms over the connector socket (protocol.md §6.15, docs/design.md "Fleet comms"): a Wheelhouse
// that says `comms` hears its fleets' comms on the socket it already holds, so it needs no second
// connection to the internet. The gateway tells it which fleets it may follow (`comms.fleets`); for each,
// the connector asks to catch up from the last cursor it kept (`comms.since`), and the gateway answers
// with a page of events (`comms.batch`), or says to start from a snapshot. Once a fleet is caught up, each
// event that commits is pushed as `comms.event`, in cursor order and once; a person's reads and anyone's
// presence follow. The socket only listens: posting stays the signed POST (§6.14), from the person's
// own browser session.
//
// A ship follows the organisation fleets it is connected to (src/grants.ts) that have fleet chat for its
// person. A grant removed, or fleet chat switched off, takes the fleet out of the list at once; a person
// leaving a fleet, within a minute (`sweep`).
//
// A Wheelhouse that also says `notify` hears its person's notifications in those fleets the same way
// (docs/notifications.md, "Delivery"): it asks `notify.since` from the last `seq` it kept, is answered
// with `notify.batch` pages, then gets each new notification or change of state as `notify.changed`, in
// `seq` order. A dismissal on one device clears the card on every other.
import type { Entitlements } from '../entitlements/service.js';
import type { FleetGrants } from '../grants.js';
import type { CommsHooks, DeviceLink, Hub } from '../relay/hub.js';
import type { Organization, OrgRole } from '../store.js';
import type { Notifications } from '../notify/notifications.js';
import type { Fleets } from '../teams/fleets.js';
import type { BusMessage } from './bus.js';
import type { Comms } from './comms.js';
import type { CommsEvent } from './store.js';

type Fleet = Organization & { role: OrgRole };

/** The comms protocol a connector speaks with feature `comms` (ready.comms). */
export const COMMS_WIRE_VERSION = 1;
/** Events held for a fleet while it catches up, at most; past it the batch says `more`, so nothing is lost. */
const MAX_HELD = 1000;
/** `comms.since` one socket may send in a minute, all its fleets together. */
const SINCE_PER_MINUTE = 120;
/** How long presence changes are gathered before one `comms.presence` goes. */
const PRESENCE_MS = 250;
const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const REF = /^[A-Za-z0-9_-]{1,64}$/;

/** One fleet a socket follows. */
interface Followed {
	fleet: Fleet;
	stop: () => void;
	/** The newest cursor sent, once the connector has caught up; null until then, when nothing is pushed. */
	cursor: number | null;
	/** Events heard while a catch-up runs, sent once it is done. */
	held: CommsEvent[] | null;
	/** More were heard than could be held: the catch-up's answer says `more`. */
	spilled: boolean;
	/** Catch-ups for this fleet run one at a time. */
	queue: Promise<void>;
	presence?: NodeJS.Timeout;
	/** The highest notification `seq` sent, once the connector has caught up on them; null until then. */
	seq: number | null;
	/** The connector has asked for this fleet's notifications: changes are queued behind its catch-up from then on. */
	notifying: boolean;
	/** Notifications' catch-ups and pushes for this fleet run one at a time, so they go in `seq` order. */
	notifyQueue: Promise<void>;
}

interface Wire {
	fleets: Map<string, Followed>;
	/** The last `comms.fleets` list sent, so an unchanged one isn't sent again. */
	told: string;
	sinceAt: number[];
	/** Rechecks of this socket's fleets run one at a time. */
	queue: Promise<void>;
}

export class CommsWire implements CommsHooks {
	private wires = new Map<DeviceLink, Wire>();
	/** Fleet notifications (src/notify/notifications.ts), for a connector that says `notify`. */
	notify?: Notifications;

	get notifies(): boolean {
		return !!this.notify;
	}

	constructor(
		private comms: Comms,
		private hub: Hub,
		private grants: FleetGrants,
		private fleets: Fleets,
		entitlements: Entitlements
	) {
		hub.comms = this;
		grants.onChange((deviceId) => {
			const link = hub.connected(deviceId);
			if (link) void this.recheck(link);
		});
		entitlements.onChange(() => this.sweep());
	}

	// ---- CommsHooks ----

	linked(link: DeviceLink): void {
		const wire: Wire = { fleets: new Map(), told: '', sinceAt: [], queue: Promise.resolve() };
		this.wires.set(link, wire);
		link.ws.once('close', () => this.unlinked(link));
		void this.recheck(link);
	}

	message(link: DeviceLink, msg: Record<string, unknown>): void {
		if (msg.t === 'comms.since') void this.since(link, msg);
		else if (msg.t === 'notify.since' && link.features.includes('notify')) void this.notifySince(link, msg);
	}

	// ---- which fleets a ship follows ----

	/** The fleets this ship may follow now: those it is connected to, with fleet chat for its person. */
	private async reachable(link: DeviceLink): Promise<Fleet[]> {
		const out: Fleet[] = [];
		for (const g of await this.grants.fleetsOf(link.device.id)) {
			const fleet = await this.fleets.of(g.slug, link.device.user_id);
			if (fleet && fleet.id === g.id && !(await this.comms.off(fleet, link.device.user_id))) out.push(fleet);
		}
		return out;
	}

	/** Brings what this socket follows up to date, and tells the connector when the list changed. */
	recheck(link: DeviceLink): Promise<void> {
		const wire = this.wires.get(link);
		if (!wire) return Promise.resolve();
		const run = wire.queue.then(async () => {
			if (link.closed || this.wires.get(link) !== wire) return;
			const now = await this.reachable(link);
			if (link.closed || this.wires.get(link) !== wire) return;
			const ids = new Set(now.map((f) => f.id));
			for (const [id, f] of wire.fleets) {
				if (ids.has(id)) continue;
				this.unfollow(f);
				wire.fleets.delete(id);
			}
			for (const fleet of now) {
				const had = wire.fleets.get(fleet.id);
				if (had) had.fleet = fleet;
				else wire.fleets.set(fleet.id, this.follow(link, fleet));
			}
			const list = now.map((f) => ({ id: f.id, slug: f.slug, name: f.name, role: f.role }));
			const told = JSON.stringify(list);
			if (told === wire.told) return;
			wire.told = told;
			link.send({ t: 'comms.fleets', v: COMMS_WIRE_VERSION, fleets: list });
		});
		wire.queue = run.catch((err) => console.error('comms: wire:', (err as Error).message));
		return wire.queue;
	}

	private follow(link: DeviceLink, fleet: Fleet): Followed {
		const f: Followed = { fleet, stop: () => {}, cursor: null, held: null, spilled: false, queue: Promise.resolve(), seq: null, notifying: false, notifyQueue: Promise.resolve() };
		f.stop = this.comms.bus.subscribe(fleet.id, (m) => this.hear(link, f, m));
		return f;
	}

	private unfollow(f: Followed): void {
		f.stop();
		clearTimeout(f.presence);
		f.cursor = null;
		f.held = null;
		f.seq = null;
		f.notifying = false;
	}

	private unlinked(link: DeviceLink): void {
		const wire = this.wires.get(link);
		if (!wire) return;
		this.wires.delete(link);
		for (const f of wire.fleets.values()) this.unfollow(f);
	}

	// ---- live ----

	private hear(link: DeviceLink, f: Followed, m: BusMessage): void {
		const slug = f.fleet.slug;
		if (m.t === 'event') {
			if (f.held) {
				if (f.held.length < MAX_HELD) f.held.push(m.event);
				else f.spilled = true;
			} else this.push(link, f, m.event);
		} else if (m.t === 'read') {
			if (m.user === link.device.user_id && f.cursor !== null) link.send({ t: 'comms.read', fleet: slug, topic: m.topic, cursor: m.cursor });
		} else if (m.t === 'notify') {
			if (m.user === link.device.user_id && f.notifying) this.notifyChanged(link, f, m.id);
		} else if (f.cursor !== null && !f.presence) {
			f.presence = setTimeout(() => {
				f.presence = undefined;
				if (link.closed || f.cursor === null) return;
				void this.comms.people(f.fleet).then(
					(people) => link.send({ t: 'comms.presence', fleet: slug, people }),
					(err) => console.error('comms: presence:', (err as Error).message)
				);
			}, PRESENCE_MS);
			f.presence.unref();
		}
	}

	/** Sends one event, unless it was sent already or the connector hasn't caught up. */
	private push(link: DeviceLink, f: Followed, e: CommsEvent): void {
		if (f.cursor === null || e.cursor <= f.cursor) return;
		f.cursor = e.cursor;
		link.send({ t: 'comms.event', fleet: f.fleet.slug, event: this.comms.eventView(e, link.device.user_id) });
	}

	// ---- comms.since → comms.batch ----

	private async since(link: DeviceLink, msg: Record<string, unknown>): Promise<void> {
		const wire = this.wires.get(link);
		if (!wire) return;
		const ref = typeof msg.ref === 'string' && REF.test(msg.ref) ? msg.ref : undefined;
		const slug = typeof msg.fleet === 'string' && SLUG.test(msg.fleet) ? msg.fleet : '';
		const answer = (body: Record<string, unknown>) => link.send({ t: 'comms.batch', fleet: slug, ...(ref ? { ref } : {}), ...body });
		const now = Date.now();
		wire.sinceAt = wire.sinceAt.filter((t) => now - t < 60_000);
		if (wire.sinceAt.length >= SINCE_PER_MINUTE) return answer({ error: 'rate_limited', message: 'Too many comms.since: wait a minute.' });
		wire.sinceAt.push(now);
		const raw = msg.after;
		if (raw !== undefined && raw !== null && (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0)) {
			return answer({ error: 'bad_request', message: 'after is the last cursor kept, or left out.' });
		}
		// A fleet just connected may not be followed yet: look again before saying no.
		let f = [...wire.fleets.values()].find((x) => x.fleet.slug === slug);
		if (!f) {
			await this.recheck(link);
			f = [...wire.fleets.values()].find((x) => x.fleet.slug === slug);
		}
		if (!f) return answer({ error: 'not_found', message: 'This ship follows no such fleet’s comms.' });
		const followed = f;
		const run = followed.queue.then(() => this.catchUp(link, followed, raw ?? undefined, answer));
		followed.queue = run.catch((err) => {
			console.error('comms: catch-up:', (err as Error).message);
			answer({ error: 'internal', message: 'Catching up failed: try again.' });
		});
		await followed.queue;
	}

	private async catchUp(link: DeviceLink, f: Followed, after: number | undefined, answer: (b: Record<string, unknown>) => void): Promise<void> {
		// Hold what lands while the page is read, so nothing committed in between is missed.
		f.cursor = null;
		f.held = [];
		f.spilled = false;
		let r;
		try {
			await this.comms.bus.ready(f.fleet.id);
			r = await this.comms.since(f.fleet, link.device.user_id, after);
		} catch (err) {
			f.held = null;
			throw err;
		}
		// Unfollowed (grant revoked, fleet chat switched off) while this awaited: say nothing, it already
		// heard `comms.fleets` drop this fleet.
		if (link.closed || f.held === null) return;
		const more = r.more || f.spilled;
		answer({ v: COMMS_WIRE_VERSION, schema: r.schema, events: r.events, cursor: r.cursor, more, snapshotRequired: r.snapshotRequired });
		const held = f.held;
		f.held = null;
		f.spilled = false;
		// Live only once caught up; until then the connector asks again from `cursor` (or a snapshot's).
		if (r.snapshotRequired || more) return;
		f.cursor = r.cursor;
		for (const e of held) this.push(link, f, e);
	}

	// ---- notify.since → notify.batch, then notify.changed ----

	private async notifySince(link: DeviceLink, msg: Record<string, unknown>): Promise<void> {
		const wire = this.wires.get(link);
		const notify = this.notify;
		if (!wire) return;
		const ref = typeof msg.ref === 'string' && REF.test(msg.ref) ? msg.ref : undefined;
		const slug = typeof msg.fleet === 'string' && SLUG.test(msg.fleet) ? msg.fleet : '';
		const answer = (body: Record<string, unknown>) => link.send({ t: 'notify.batch', fleet: slug, ...(ref ? { ref } : {}), ...body });
		if (!notify) return answer({ error: 'not_found', message: 'This gateway has no notifications.' });
		const now = Date.now();
		wire.sinceAt = wire.sinceAt.filter((t) => now - t < 60_000);
		if (wire.sinceAt.length >= SINCE_PER_MINUTE) return answer({ error: 'rate_limited', message: 'Too many notify.since: wait a minute.' });
		wire.sinceAt.push(now);
		const raw = msg.after;
		if (raw !== undefined && raw !== null && (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0)) return answer({ error: 'bad_request', message: 'after is the last seq kept, or left out.' });
		let f = [...wire.fleets.values()].find((x) => x.fleet.slug === slug);
		if (!f) {
			await this.recheck(link);
			f = [...wire.fleets.values()].find((x) => x.fleet.slug === slug);
		}
		if (!f) return answer({ error: 'not_found', message: 'This ship follows no such fleet’s notifications.' });
		const followed = f;
		followed.notifying = true;
		followed.notifyQueue = followed.notifyQueue
			.then(async () => {
				// Changes heard while the page is read wait behind it in this queue, then go if they are newer.
				followed.seq = null;
				const r = await notify.store.since(followed.fleet.id, link.device.user_id, raw ?? undefined);
				if (link.closed || !wire.fleets.has(followed.fleet.id)) return;
				answer({ v: COMMS_WIRE_VERSION, schema: 'fleetyard-notifications.v1', notifications: r.notifications, seq: r.seq, more: r.more });
				if (!r.more) followed.seq = r.seq;
			})
			.catch((err) => {
				console.error('notify: catch-up:', (err as Error).message);
				answer({ error: 'internal', message: 'Catching up failed: try again.' });
			});
		await followed.notifyQueue;
	}

	/** Sends one of the person's notifications as it is now, unless it was sent already. */
	private notifyChanged(link: DeviceLink, f: Followed, id: string): void {
		const notify = this.notify;
		if (!notify) return;
		f.notifyQueue = f.notifyQueue
			.then(async () => {
				if (f.seq === null || link.closed) return;
				const n = await notify.store.get(f.fleet.id, link.device.user_id, id);
				if (!n || f.seq === null || n.seq <= f.seq) return;
				f.seq = n.seq;
				link.send({ t: 'notify.changed', fleet: f.fleet.slug, notification: n });
			})
			.catch((err) => console.error('notify: push:', (err as Error).message));
	}

	// ---- upkeep ----

	/** Run about once a minute, and when what a fleet may use changes: rechecks every socket's fleets. */
	sweep(): void {
		for (const link of this.wires.keys()) void this.recheck(link);
	}

	/** How many sockets follow comms now. */
	get size(): number {
		return this.wires.size;
	}
}
