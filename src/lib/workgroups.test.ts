import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '$lib/types';
import { taskSummary } from '../../tests/helpers/task-summary';
import {
	partKind,
	partName,
	rootOf,
	workGroups,
	workLinks,
	workMembers,
	workTitle
} from './workgroups';

const task = (id: string, o: Partial<TaskSummary> = {}) => taskSummary(id, 'working', o);
const decision = (id: string, origin: string | null, o: Partial<TaskSummary> = {}) =>
	taskSummary(id, 'needs-decision', { kind: 'captain', origin, ...o });

describe('pieces of work', () => {
	// The launch kit on 26 Dec: a scout, its review, and two re-shoots that follow it.
	const kit = [
		task('wh-launch-campaign', {
			kind: 'scout',
			track: 'scout',
			shortTitle: 'Wheelhouse launch campaign kit (reel, cut-downs, ads)',
			since: '2026-12-26T08:00:00Z'
		}),
		decision('wh-campaign-review', 'wh-launch-campaign', {
			shortTitle: 'Wheelhouse launch campaign kit: approve or send notes?',
			since: '2026-12-26T09:00:00Z'
		}),
		task('wh-launch-darkmode', {
			origin: 'wh-launch-campaign',
			shortTitle: 'Wheelhouse launch kit: re-shoot every view in dark mode',
			since: '2026-12-26T11:00:00Z'
		}),
		task('wh-launch-rework', {
			origin: 'wh-launch-darkmode',
			shortTitle: 'Wheelhouse launch kit: steadier, wider videos',
			since: '2026-12-26T14:00:00Z'
		})
	];

	it('follows origins up several levels to one root', () => {
		const links = workLinks(kit);
		expect(rootOf('wh-launch-rework', links)).toBe('wh-launch-campaign');
		const [g, ...rest] = workGroups(kit, links);
		expect(rest).toEqual([]);
		expect(g.key).toBe('wh-launch-campaign');
		expect(g.members.map((t) => t.id)).toEqual([
			'wh-launch-campaign',
			'wh-campaign-review',
			'wh-launch-darkmode',
			'wh-launch-rework'
		]);
		expect(workTitle(g)).toBe('Wheelhouse launch campaign kit');
		expect(g.members.map((t) => partKind(t, g.members))).toEqual([
			'scout',
			'decision',
			'follow-up',
			'follow-up'
		]);
		expect(partName(g.members[2])).toBe('Re-shoot every view in dark mode');
	});

	it('focusing any part reads every part, the root included', () => {
		const links = workLinks(kit);
		const all = new Set(kit.map((t) => t.id));
		for (const t of kit) expect(workMembers(t.id, kit, links)).toEqual(all);
	});

	it('keeps a task with no origin, and the work of a name it shares, on its own', () => {
		const tasks = [...kit, task('wh-launch'), task('wh-launch-campaign-2')];
		const groups = workGroups(tasks);
		expect(groups.map((g) => g.members.length)).toEqual([4, 1, 1]);
		expect(workMembers('wh-launch', tasks, workLinks(tasks))).toEqual(new Set(['wh-launch']));
	});

	it('groups several open calls with the work they are about', () => {
		const tasks = [
			task('build'),
			decision('build-go', 'build'),
			decision('build-merge', 'build'),
			task('other')
		];
		const groups = workGroups(tasks);
		expect(groups.map((g) => g.members.map((t) => t.id))).toEqual([
			['build', 'build-go', 'build-merge'],
			['other']
		]);
	});

	it('titles work whose call came first by its work, and lists the lead first', () => {
		const tasks = [
			task('entries', { origin: 'entries-go', shortTitle: 'Little Log: entries not shared - fix' }),
			decision('entries-go', null, { shortTitle: 'Investigate and fix entries not shared?' })
		];
		const [g] = workGroups(tasks);
		expect(g.key).toBe('entries-go');
		expect(g.members.map((t) => t.id)).toEqual(['entries-go', 'entries']);
		expect(workTitle(g)).toBe('Entries not shared');
		expect(partKind(g.members[1], g.members)).toBe('build');
	});

	it('keeps a pruned lead’s id as the key, so its follow-ups still group', () => {
		const tasks = [task('a', { origin: 'gone' }), task('b', { origin: 'gone' })];
		const groups = workGroups(tasks);
		expect(groups).toHaveLength(1);
		expect(groups[0].key).toBe('gone');
		expect(workMembers('a', tasks, workLinks(tasks))).toEqual(new Set(['a', 'b', 'gone']));
	});

	it('stops at a cycle, and takes a hold card’s origin where the task names none', () => {
		const cycle = [task('x', { origin: 'y' }), task('y', { origin: 'x' })];
		expect(
			workGroups(cycle)
				.flatMap((g) => g.members.map((t) => t.id))
				.sort()
		).toEqual(['x', 'y']);
		expect(['x', 'y']).toContain(rootOf('x', workLinks(cycle)));
		const mate = [task('plan@tokyo'), decision('plan-go@tokyo', null)];
		const links = workLinks(mate, [['plan-go@tokyo', 'plan@tokyo']]);
		expect(workGroups(mate, links)).toHaveLength(1);
	});
});
