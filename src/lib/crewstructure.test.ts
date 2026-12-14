import { describe, expect, it } from 'vitest';
import {
	CREW_SCHEMA,
	crewAt,
	crewGist,
	crewNote,
	crewWords,
	foldCrew,
	hasCrew,
	MAX_DEPTH,
	parseCrewEvent,
	type CrewEvent,
	type CrewReport
} from './crewstructure';

const T = 1_797_266_300_000;
const source = { type: 'plugin' as const, name: 'lead-peer', version: '0.1.0' };
let n = 0;
/** An event `m` minutes after T. */
function ev(m: number, agent: string, kind: string, extra: object = {}): CrewEvent {
	const e = parseCrewEvent({
		v: 1,
		id: `test-${String(n++).padStart(4, '0')}`,
		at: T + m * 60_000,
		task: 'demo',
		agent,
		kind,
		source,
		...extra
	});
	if (!e) throw new Error(`not an event: ${kind}`);
	return e;
}

describe('parseCrewEvent', () => {
	const base = { v: 1, id: 'lp_7c1a0000', at: T, task: 'demo', agent: 'main', source };

	it('reads the seven kinds and cuts summaries to their cap', () => {
		const e = parseCrewEvent({
			...base,
			kind: 'step.finished',
			step: 'api',
			outcome: 'ok',
			summary: 'x'.repeat(500)
		});
		expect(e).toMatchObject({ kind: 'step.finished', step: 'api', outcome: 'ok' });
		expect(e && e.kind === 'step.finished' && e.summary?.length).toBe(200);
	});

	it('ignores another version, an unknown kind and malformed lines', () => {
		expect(parseCrewEvent({ ...base, v: 2, kind: 'agent.joined' })).toBeNull();
		expect(parseCrewEvent({ ...base, kind: 'decision' })).toBeNull();
		expect(parseCrewEvent({ ...base, id: 'x', kind: 'agent.joined' })).toBeNull();
		expect(parseCrewEvent({ ...base, kind: 'message', to: 'peer' })).toBeNull();
		expect(parseCrewEvent({ ...base, source: { type: 'other' }, kind: 'agent.joined' })).toBeNull();
		expect(parseCrewEvent('not an object')).toBeNull();
	});
});

describe('foldCrew', () => {
	it('folds lanes by time, whatever order the events came in, and dedupes on id', () => {
		const events = [
			ev(0, 'main', 'agent.joined', { crew: 'lead-peer', name: 'Lead' }),
			ev(1, 'main', 'message', { to: 'api', intent: 'handoff', step: 'api', summary: 'Endpoint' }),
			ev(1.1, 'api', 'agent.joined', { parent: 'main', name: 'API peer' }),
			ev(1.2, 'api', 'agent.role', { role: 'api', owns: ['src/lib/server/**'] }),
			ev(1.3, 'api', 'step.started', { step: 'api', title: 'Endpoint' }),
			ev(2, 'api', 'skill.used', { skill: 'superpowers:tdd', step: 'api', via: 'read' }),
			ev(9, 'api', 'step.finished', { step: 'api', outcome: 'ok', summary: '6 tests' }),
			ev(9.1, 'api', 'message', { to: 'main', intent: 'result', step: 'api' }),
			ev(9.2, 'api', 'agent.left', { outcome: 'done' }),
			ev(3, 'ui', 'agent.joined', { parent: 'main', name: 'UI peer' }),
			ev(3.1, 'ui', 'step.started', { step: 'lanes', title: 'Lanes' }),
			ev(5, 'ui', 'step.finished', { step: 'lanes', outcome: 'failed' })
		];
		const f = foldCrew([...events].reverse().concat(events[1]));
		expect(f.crew).toBe('lead-peer');
		expect(f.agents.map((a) => [a.id, a.depth])).toEqual([
			['main', 0],
			['api', 1],
			['ui', 1]
		]);
		const api = f.agents[1];
		expect(api).toMatchObject({ name: 'API peer', role: 'api', outcome: 'done' });
		expect(api.steps).toHaveLength(1);
		expect(api.steps[0]).toMatchObject({ title: 'Endpoint', outcome: 'ok', summary: '6 tests' });
		expect(api.steps[0].skills).toEqual([
			{ skill: 'superpowers:tdd', via: 'read', at: T + 2 * 60_000 }
		]);
		expect(f.stats).toEqual({
			agents: 3,
			working: 0,
			handoffs: 1,
			results: 1,
			asks: 0,
			failed: 1
		});
		expect(crewGist(f)).toBe('lead/peer · 3 agents · 1 handoff · 1 back · 1 failed');
		// The handoff that brought it in is when it joined.
		expect(crewAt(f)).toBe(T + 60_000);
		expect(crewWords(f, events[1]).text).toBe('Lead handed work to API peer: Endpoint');
	});

	it('tolerates missing pairs: an agent that never joined, a finish with no start', () => {
		const f = foldCrew([
			ev(0, 'helper', 'step.finished', { step: 'scan', outcome: 'ok' }),
			ev(1, 'helper', 'step.started', { step: 'more', title: 'More' })
		]);
		expect(f.agents.map((a) => a.id)).toEqual(['main', 'helper']);
		expect(f.agents[1].parent).toBe('main');
		expect(f.agents[1].steps.map((s) => [s.id, s.outcome])).toEqual([
			['scan', 'ok'],
			['more', null]
		]);
		expect(f.stats.working).toBe(1);
		expect(hasCrew(f)).toBe(true);
	});

	it('folds an agent tree deeper than the bound into its deepest lane', () => {
		const chain = ['main', 'a', 'b', 'c', 'd', 'e', 'f'];
		const f = foldCrew(
			chain.map((id, i) => ev(i, id, 'agent.joined', i ? { parent: chain[i - 1] } : {}))
		);
		expect(f.agents.map((a) => a.id)).toEqual(chain.slice(0, MAX_DEPTH + 1));
		expect(f.agents.at(-1)?.folded).toBe(2);
	});

	it('a worker that never delegates has no crew to draw', () => {
		const f = foldCrew([ev(0, 'main', 'agent.joined', {})]);
		expect(hasCrew(f)).toBe(false);
		expect(hasCrew(foldCrew([]))).toBe(false);
	});

	it('says plainly when the worker worked alone, or why its crew cannot be read', () => {
		const report = (events: CrewEvent[], live: boolean): CrewReport => ({
			schema: CREW_SCHEMA,
			fold: foldCrew(events),
			activity: {},
			live,
			until: T
		});
		const alone = [ev(0, 'main', 'agent.joined', {})];
		expect(crewNote(report(alone, true), null)).toBe(
			'No helpers so far: the worker is working alone.'
		);
		expect(crewNote(report(alone, false), null)).toBe('No helpers: the worker worked alone.');
		const crew = [...alone, ev(1, 'helper', 'agent.joined', { parent: 'main' })];
		expect(crewNote(report(crew, true), null)).toBeNull();
		// Nothing of the worker's read yet: nothing to say.
		expect(crewNote(report([], true), null)).toBeNull();
		expect(crewNote(null, 'this worker runs codex.')).toBe(
			'No crew shown: this worker runs codex.'
		);
		expect(crewNote(null, null)).toBeNull();
	});
});
