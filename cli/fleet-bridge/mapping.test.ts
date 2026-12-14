import { describe, expect, it } from 'vitest';
import { eventIdOf, prIn, shipEventOf, type TaskEventRow } from './mapping';

const row = (over: Partial<TaskEventRow>): TaskEventRow => ({
	task_id: 'spk00001',
	key: 'PERS-7',
	at: 1797259707000,
	kind: 'dispatched',
	text: null,
	title: 'Add dark mode toggle',
	task_kind: 'work',
	project_key: 'PERS',
	...over
});
const PR = 'https://github.com/Acme/web/pull/42';
const none = () => null;

describe('Infinitary task events as ship events', () => {
	it('maps each kind the fleet hears', () => {
		const pr = { url: PR, repo: 'acme/web', number: 42 };
		const prOf = () => pr;
		const as = (r: Partial<TaskEventRow>) => shipEventOf(row(r), prOf);
		expect(as({ kind: 'dispatched' })?.kind).toBe('ship.task.dispatched');
		expect(as({ kind: 'pr_opened', text: `PR #42 ${PR}` })).toMatchObject({
			kind: 'ship.pr.raised',
			pr: { url: PR, repo: 'acme/web', number: 42, title: 'Add dark mode toggle' }
		});
		expect(as({ kind: 'ci', text: 'checks failed: build (lint)' })).toMatchObject({
			kind: 'ship.task.waiting',
			waiting: { why: 'Checks failing: checks failed: build (lint)' }
		});
		expect(as({ kind: 'ci', text: 'checks passed' })).toMatchObject({
			kind: 'ship.task.step',
			step: 'Validating'
		});
		expect(as({ kind: 'review' })).toMatchObject({ kind: 'ship.task.step', step: 'Review' });
		expect(as({ kind: 'landed' })).toMatchObject({ kind: 'ship.task.step', step: 'Landed' });
		expect(as({ kind: 'merged' })).toMatchObject({ kind: 'ship.pr.merged', pr });
		expect(as({ kind: 'status', text: 'PR closed without merging' })).toMatchObject({
			kind: 'ship.pr.closed',
			pr
		});
		expect(as({ kind: 'status', text: 'Moved to the backlog' })).toBeNull();
		expect(as({ kind: 'note', text: 'anything' })).toBeNull();
	});

	it('names the task and its project, within what Fleetyard takes', () => {
		const e = shipEventOf(row({ title: 'x'.repeat(300) }), none);
		expect(e?.task).toEqual({ id: 'spk00001', title: 'x'.repeat(200), project: 'PERS' });
		expect(shipEventOf(row({ title: null, project_key: null }), none)?.task).toEqual({
			id: 'spk00001',
			title: 'PERS-7'
		});
	});

	it('never sends the app’s own Settings changes', () => {
		expect(shipEventOf(row({ task_kind: 'operation' }), none)).toBeNull();
	});

	it('sends no PR it cannot name: a pr_opened whose words changed, a merge with no PR known', () => {
		expect(
			shipEventOf(row({ kind: 'pr_opened', text: 'Pushed the branch fix/x' }), none)
		).toBeNull();
		expect(shipEventOf(row({ kind: 'merged' }), none)).toBeNull();
		expect(prIn('PR #7 https://github.com/a/b/pull/7 and more')).toEqual({
			url: 'https://github.com/a/b/pull/7',
			repo: 'a/b',
			number: 7
		});
	});

	it('gives the same row the same id, one the gateway takes, whatever the task id holds', () => {
		const r = row({ task_id: 'task with spaces/and:colons' });
		expect(eventIdOf(r)).toBe(eventIdOf({ ...r }));
		expect(eventIdOf(r)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
		expect(eventIdOf(r)).not.toBe(eventIdOf({ ...r, at: r.at + 1 }));
		expect(eventIdOf(r)).not.toBe(eventIdOf({ ...r, text: 'other' }));
	});
});
