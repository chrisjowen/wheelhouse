// Who in a fleet is around (docs/design.md, "Fleet comms"): presence only, never what anyone runs, and
// never written down. Someone is Around while any of their own computers is connected to the gateway or
// they have the fleet open on Fleetyard, Away otherwise, and Heads down while they say so: a switch held
// in memory that turns itself off after 12 hours.

/** How long Heads down lasts unless it is turned off sooner. */
export const HEADS_DOWN_MS = 12 * 60 * 60_000;

export type PresenceWord = 'around' | 'heads_down' | 'away';

/** Someone's presence: the word the fleet sees, and whether their first mate's computer is connected. */
export interface PresenceOf {
	presence: PresenceWord;
	mateAboard: boolean;
}

const socketKey = (orgId: string, userId: string): string => `${orgId}\u0000${userId}`;

export class Presence {
	private headsDown = new Map<string, { until: number; timer: NodeJS.Timeout }>();
	/** Open Fleetyard live-comms sockets, counted per fleet: a page open for one fleet doesn't count for another. */
	private sockets = new Map<string, number>();
	/** Told when someone's presence may have changed. */
	onChange?: (userId: string) => void;

	constructor(
		/** The fleet's people with one of their own computers (never a cloud machine) connected now. */
		private aboard: (orgId: string) => Promise<Set<string>> = async () => new Set(),
		private now: () => number = Date.now
	) {}

	isHeadsDown(userId: string): boolean {
		const h = this.headsDown.get(userId);
		return !!h && h.until > this.now();
	}

	/** Turns Heads down on (for 12 hours) or off for this person. Whether it changed. */
	setHeadsDown(userId: string, on: boolean): boolean {
		const was = this.isHeadsDown(userId);
		const held = this.headsDown.get(userId);
		if (held) clearTimeout(held.timer);
		this.headsDown.delete(userId);
		if (on) {
			const timer = setTimeout(() => {
				this.headsDown.delete(userId);
				this.onChange?.(userId);
			}, HEADS_DOWN_MS);
			timer.unref();
			this.headsDown.set(userId, { until: this.now() + HEADS_DOWN_MS, timer });
		}
		if (was !== on) this.onChange?.(userId);
		return was !== on;
	}

	/** A Fleetyard window of theirs opened this fleet's live socket. */
	opened(orgId: string, userId: string): void {
		const key = socketKey(orgId, userId);
		const n = this.sockets.get(key) ?? 0;
		this.sockets.set(key, n + 1);
		if (n === 0) this.onChange?.(userId);
	}

	/** One of their Fleetyard windows closed this fleet's live socket. */
	closed(orgId: string, userId: string): void {
		const key = socketKey(orgId, userId);
		const n = (this.sockets.get(key) ?? 1) - 1;
		if (n > 0) this.sockets.set(key, n);
		else {
			this.sockets.delete(key);
			this.onChange?.(userId);
		}
	}

	/** Each of these people's presence in this fleet. */
	async of(orgId: string, userIds: string[]): Promise<Map<string, PresenceOf>> {
		const aboard = await this.aboard(orgId);
		return new Map(
			userIds.map((id) => {
				const around = aboard.has(id) || (this.sockets.get(socketKey(orgId, id)) ?? 0) > 0;
				return [id, { presence: this.isHeadsDown(id) ? 'heads_down' : around ? 'around' : 'away', mateAboard: aboard.has(id) }];
			})
		);
	}

	/** Forgets everything and tells no one any more, as the gateway stops. */
	close(): void {
		this.onChange = undefined;
		for (const h of this.headsDown.values()) clearTimeout(h.timer);
		this.headsDown.clear();
	}
}
