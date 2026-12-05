import { optionsFor, type InboxCard } from '$lib/inbox';
import type { MateTask, SecondMate } from '$lib/types';

/** Fixtures for Fleet panels' tests: a second mate, one of its tasks, and a question in Decisions. */

export const mateTask = (id: string, o: Partial<MateTask> = {}): MateTask => ({
	id,
	title: `Task ${id}`,
	projectId: null,
	status: 'working',
	statusLabel: 'Working',
	doing: null,
	since: null,
	completedOn: null,
	pr: null,
	report: null,
	...o
});

export const panelMate = (id: string, o: Partial<SecondMate> = {}): SecondMate => ({
	id,
	where: 'local',
	host: null,
	link: null,
	home: `/home/fm/${id}`,
	stateLabel: 'Working',
	tone: 'working',
	health: {
		online: 'online',
		text: 'Online',
		reason: null,
		observedAt: null,
		ageSeconds: 10,
		cached: false,
		host: { cpu: null, memory: null, disk: null },
		hostNote: null
	},
	projects: ['docket-cloud'],
	inFlight: [],
	queued: [],
	landed: [],
	prs: [],
	previews: [],
	previewNote: null,
	decisions: 0,
	captainDecisions: 0,
	omitted: [],
	lastReport: null,
	peek: { available: false, reason: 'Not in tests.' },
	...o
});

export const mateCard = (mate: string, key: string, o: Partial<InboxCard> = {}): InboxCard => ({
	id: `${mate}:${key}`,
	taskId: mate,
	taskTitle: mate,
	projectId: null,
	kind: 'decision',
	key,
	question: `${key}?`,
	title: `${key}?`,
	origin: null,
	following: null,
	askedAt: '2026-12-05T01:00:00.000Z',
	owner: 'captain',
	evidence: {
		text: null,
		report: null,
		findings: [],
		file: null,
		pr: null,
		preview: null,
		previewTask: null,
		board: null,
		checks: null,
		screenshots: [],
		docs: []
	},
	options: optionsFor('decision'),
	recommendation: null,
	choices: null,
	secondMate: { id: mate, taskId: null, taskTitle: null },
	sent: null,
	...o
});
