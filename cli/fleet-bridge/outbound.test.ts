import { describe, expect, it } from 'vitest';
import type { Axi } from './axi';
import type { BridgeShipEvent, TaskEventRow } from './mapping';
import { sendTaskEvents, type SentOutcome } from './outbound';
import { EMPTY_STATE, type State } from './store';

/** Infinitary's views as a list of rows, answered as `infinitary-axi api inf:sql:query` would. */
function infinitary(rows: TaskEventRow[], major = 1) {
	return {
		rows,
		viewsVersion: async () => ({ ok: true as const, value: { major, minor: 3 } }),
		sql: async (sql: string, params: unknown[]) => {
			if (sql.includes("kind = 'pr_opened'"))
				return {
					ok: true as const,
					value: rows
						.filter((r) => r.kind === 'pr_opened' && params.includes(r.task_id))
						.map((r) => ({ task_id: r.task_id, text: r.text }))
				};
			const after = params[0] as number;
			return {
				ok: true as const,
				value: rows.filter((r) => r.at >= after).sort((a, b) => a.at - b.at) as unknown as Record<
					string,
					unknown
				>[]
			};
		}
	};
}

/** A gateway that keeps what it was sent, by id, answering a repeat `replay`. */
function gateway(limitAfter = Infinity) {
	const kept = new Map<string, BridgeShipEvent>();
	const requests: BridgeShipEvent[][] = [];
	const send = async (events: BridgeShipEvent[]) => {
		requests.push(events);
		const out: SentOutcome[] = events.map((e) => {
			if (kept.size >= limitAfter && !kept.has(e.id)) return { id: e.id, outcome: 'limited' };
			const replay = kept.has(e.id);
			kept.set(e.id, e);
			return { id: e.id, outcome: replay ? 'replay' : 'accepted' };
		});
		return { ok: true as const, events: out };
	};
	return { kept, requests, send };
}

const row = (
	n: number,
	at: number,
	kind = 'dispatched',
	text: string | null = null
): TaskEventRow => ({
	task_id: `t${n}`,
	key: `PERS-${n}`,
	at,
	kind,
	text,
	title: `Task ${n}`,
	task_kind: 'work',
	project_key: 'PERS'
});

const fresh = (): State => structuredClone(EMPTY_STATE);
const T0 = 1_797_000_000_000;

describe('Infinitary → the fleet', () => {
	it('marks where now is on the first tick, and sends nothing from before', async () => {
		const inf = infinitary([row(1, T0 - 5000)]);
		const gw = gateway();
		const state = fresh();
		const r = await sendTaskEvents(inf as unknown as Axi, state, gw.send, T0);
		expect(r.sent).toBe(0);
		expect(gw.requests).toHaveLength(0);
		expect(state.eventsAt).toBe(T0);
	});

	it('sends what is new in batches of 25, and the next tick sends nothing twice', async () => {
		const rows = Array.from({ length: 60 }, (_, i) => row(i, T0 + 1000 + Math.floor(i / 2)));
		const inf = infinitary(rows);
		const gw = gateway();
		const state = { ...fresh(), eventsAt: T0 };
		const r = await sendTaskEvents(inf as unknown as Axi, state, gw.send, T0);
		expect(r.sent).toBe(60);
		expect(gw.requests.map((b) => b.length)).toEqual([25, 25, 10]);
		expect(state.eventsAt).toBe(T0 + 1029);
		expect(state.sentAtCursor).toHaveLength(2);

		// The read starts at the cursor (`at >=`), so its own millisecond comes back; nothing goes.
		const again = await sendTaskEvents(inf as unknown as Axi, state, gw.send, T0);
		expect(again.read).toBe(2);
		expect(again.sent).toBe(0);
		expect(gw.requests).toHaveLength(3);

		// A row written later in that same millisecond is still sent.
		inf.rows.push(row(99, T0 + 1029));
		const late = await sendTaskEvents(inf as unknown as Axi, state, gw.send, T0);
		expect(late.sent).toBe(1);
		expect(gw.requests.at(-1)!.map((e) => e.task.id)).toEqual(['t99']);
	});

	it('is idempotent across a lost save: the same rows again are the gateway’s replays', async () => {
		const inf = infinitary([row(1, T0 + 1), row(2, T0 + 2)]);
		const gw = gateway();
		const before = { ...fresh(), eventsAt: T0 };
		await sendTaskEvents(inf as unknown as Axi, structuredClone(before), gw.send, T0);
		const r = await sendTaskEvents(inf as unknown as Axi, structuredClone(before), gw.send, T0);
		expect(r.sent).toBe(0);
		expect(gw.kept.size).toBe(2);
	});

	it('holds the cursor at the first event the gateway limited, and sends it next tick', async () => {
		const inf = infinitary([row(1, T0 + 1), row(2, T0 + 2), row(3, T0 + 3)]);
		const limited = gateway(2);
		const state = { ...fresh(), eventsAt: T0 };
		const r = await sendTaskEvents(inf as unknown as Axi, state, limited.send, T0);
		expect(r.sent).toBe(2);
		expect(state.eventsAt).toBe(T0 + 2);
		const open = gateway();
		const next = await sendTaskEvents(inf as unknown as Axi, state, open.send, T0);
		expect(next.sent).toBe(1);
		expect(open.requests.flat().map((e) => e.task.id)).toEqual(['t3']);
		expect(state.eventsAt).toBe(T0 + 3);
	});

	it('leaves the cursor where it was when the gateway cannot be reached', async () => {
		const inf = infinitary([row(1, T0 + 1)]);
		const state = { ...fresh(), eventsAt: T0 };
		const r = await sendTaskEvents(
			inf as unknown as Axi,
			state,
			async () => ({ ok: false, message: 'Fleetyard could not be reached.' }),
			T0
		);
		expect(r.error).toContain('could not be reached');
		expect(state.eventsAt).toBe(T0);
	});

	it('names a merge’s PR from its task’s pr_opened, read before the bridge started', async () => {
		const pr = 'https://github.com/acme/web/pull/42';
		const inf = infinitary([
			row(7, T0 - 100, 'pr_opened', `PR #42 ${pr}`),
			row(7, T0 + 5, 'merged')
		]);
		const gw = gateway();
		const state = { ...fresh(), eventsAt: T0 };
		await sendTaskEvents(inf as unknown as Axi, state, gw.send, T0);
		expect(gw.requests.flat()).toMatchObject([
			{ kind: 'ship.pr.merged', pr: { url: pr, repo: 'acme/web', number: 42 } }
		]);
	});

	it('fails closed on views it was not written for', async () => {
		const gw = gateway();
		const state = { ...fresh(), eventsAt: T0 };
		const r = await sendTaskEvents(
			infinitary([row(1, T0 + 1)], 2) as unknown as Axi,
			state,
			gw.send,
			T0
		);
		expect(r.error).toContain('version 1 only');
		expect(gw.requests).toHaveLength(0);
	});
});
