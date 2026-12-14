// Presence (src/comms/presence.ts): Around while a computer of theirs is connected or a Fleetyard window is
// open, Heads down while they say so and for 12 hours at most, Away otherwise; each change is told once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEADS_DOWN_MS, Presence } from '../src/comms/presence.js';

describe('presence', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it('is around from a connected computer or an open window, and away when both are gone', async () => {
		const aboard = new Set<string>();
		const p = new Presence(async () => aboard);
		const told: string[] = [];
		p.onChange = (u) => told.push(u);
		const of = async (u: string) => (await p.of('fleet', [u])).get(u);
		expect(await of('ann')).toEqual({ presence: 'away', mateAboard: false });
		aboard.add('ann');
		expect(await of('ann')).toEqual({ presence: 'around', mateAboard: true });
		aboard.delete('ann');
		p.opened('fleet', 'ann');
		p.opened('fleet', 'ann');
		expect(await of('ann')).toEqual({ presence: 'around', mateAboard: false });
		p.closed('fleet', 'ann');
		expect(await of('ann')).toMatchObject({ presence: 'around' });
		p.closed('fleet', 'ann');
		expect(await of('ann')).toMatchObject({ presence: 'away' });
		// Told on the first window and the last, not each one.
		expect(told).toEqual(['ann', 'ann']);
	});

	it('opening one fleet does not make someone around in another fleet', async () => {
		const p = new Presence(async () => new Set());
		p.opened('fleet-a', 'ann');
		expect((await p.of('fleet-a', ['ann'])).get('ann')).toMatchObject({ presence: 'around' });
		expect((await p.of('fleet-b', ['ann'])).get('ann')).toMatchObject({ presence: 'away' });
		p.closed('fleet-a', 'ann');
	});

	it('holds Heads down for 12 hours at most, and tells when it ends', async () => {
		const p = new Presence(async () => new Set(['bea']));
		const told: string[] = [];
		p.onChange = (u) => told.push(u);
		expect(p.setHeadsDown('bea', true)).toBe(true);
		expect(p.setHeadsDown('bea', true)).toBe(false);
		expect((await p.of('fleet', ['bea'])).get('bea')).toEqual({ presence: 'heads_down', mateAboard: true });
		vi.advanceTimersByTime(HEADS_DOWN_MS + 1);
		expect(p.isHeadsDown('bea')).toBe(false);
		expect((await p.of('fleet', ['bea'])).get('bea')).toMatchObject({ presence: 'around' });
		expect(told).toEqual(['bea', 'bea']);
		p.close();
	});
});
