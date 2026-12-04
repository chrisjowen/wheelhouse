import { describe, expect, it } from 'vitest';
import { optionsFor, type InboxCard } from '$lib/inbox';
import type { SecondMate, TaskSummary } from '$lib/types';
import { prGreen, question, taskSummary } from '../../tests/helpers/task-summary';
import {
	ALL_CREWS,
	DECISION_STATE,
	OWN_CREW,
	byCrew,
	crewChoice,
	crewOfCard,
	crewOfTask,
	crewmateOf,
	crewsOf,
	deckOf,
	deckSections,
	lineState,
	sharedSuffix,
	shortAge
} from './ondeck';

const NOW = Date.parse('2026-10-27T10:00:00Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const mate = (id: string, host: string | null): SecondMate => ({
	id,
	where: host ? 'remote' : 'local',
	host,
	link: null,
	home: null,
	stateLabel: 'Working',
	tone: 'working',
	health: {
		online: 'online',
		text: 'Online',
		reason: null,
		observedAt: null,
		ageSeconds: 5,
		cached: false,
		host: { cpu: null, memory: null, disk: null },
		hostNote: null
	},
	projects: [],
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
	peek: { available: true, reason: null }
});

const onMate = (t: TaskSummary, id: string, host: string | null = 'box'): TaskSummary => ({
	...t,
	id: `${t.id}@${id}`,
	secondMate: { id, host, where: host ? 'remote' : 'local' }
});

const card = (o: Partial<InboxCard>): InboxCard => ({
	id: 'x:captain-hold',
	taskId: 'x',
	taskTitle: 'x',
	projectId: 'lumen',
	kind: 'hold',
	key: 'captain-hold',
	question: 'Flag or everyone?',
	title: 'Flag or everyone?',
	origin: null,
	following: null,
	askedAt: minsAgo(20),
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
	options: optionsFor('hold'),
	recommendation: null,
	choices: null,
	sent: null,
	...o
});

const of = (cards: InboxCard[]) => ({ shown: cards, all: cards });

describe('crews', () => {
	it('puts Firstmate’s own crew first, then each second mate in the fleet’s order', () => {
		const crews = crewsOf([mate('hostinger-mate', 'hostinger'), mate('aws-mate', 'aws')]);
		expect(crews.map((c) => [c.id, c.label, c.short])).toEqual([
			[OWN_CREW, 'Firstmate', 'Firstmate'],
			['hostinger-mate', 'hostinger-mate', 'hostinger'],
			['aws-mate', 'aws-mate', 'aws']
		]);
	});

	it('keeps a second mate’s id as its name, with the alias the captain gave it after', () => {
		const crews = crewsOf(
			[mate('docket-mate', 'hostinger'), mate('aws-mate', 'aws')],
			[{ crew: 'gone-mate' }],
			{ 'docket-mate': 'Captin Birdseye', 'gone-mate': 'Old box' }
		);
		expect(crews.map((c) => [c.id, c.label, c.short])).toEqual([
			[OWN_CREW, 'Firstmate', 'Firstmate'],
			['docket-mate', 'docket-mate · Captin Birdseye', 'docket'],
			['aws-mate', 'aws-mate', 'aws'],
			['gone-mate', 'gone-mate · Old box', 'gone']
		]);
	});

	it('gives a crew the lines name but the fleet does not a group of its own', () => {
		const crews = crewsOf(
			[mate('tokyo', 'box')],
			[{ crew: OWN_CREW }, { crew: 'gone' }, { crew: 'tokyo' }]
		);
		expect(crews.map((c) => [c.id, c.mate?.id ?? null])).toEqual([
			[OWN_CREW, null],
			['tokyo', 'tokyo'],
			['gone', null]
		]);
	});

	it('drops only a suffix every second mate shares, and never the whole name', () => {
		expect(sharedSuffix(['hostinger-mate', 'aws-mate'])).toBe('-mate');
		expect(sharedSuffix(['tokyo', 'paris'])).toBe('');
		expect(sharedSuffix(['north-mate', 'south'])).toBe('');
		expect(sharedSuffix(['solo-mate'])).toBe('');
		expect(sharedSuffix(['-mate', 'aws-mate'])).toBe('');
	});

	it('remembers a crew only while it is in the fleet', () => {
		const crews = crewsOf([mate('tokyo', 'box')]);
		expect(crewChoice('tokyo', crews)).toBe('tokyo');
		expect(crewChoice(OWN_CREW, crews)).toBe(OWN_CREW);
		expect(crewChoice('gone', crews)).toBe(ALL_CREWS);
		expect(crewChoice(null, crews)).toBe(ALL_CREWS);
	});

	it('knows whose crew a task and a decision belong to', () => {
		const theirs = onMate(taskSummary('pdf', 'working'), 'tokyo');
		expect(crewOfTask(taskSummary('own', 'working'))).toBe(OWN_CREW);
		expect(crewOfTask(theirs)).toBe('tokyo');
		expect(crewOfCard(card({ secondMate: { id: 'paris', taskId: 'a', taskTitle: 'A' } }), [])).toBe(
			'paris'
		);
		expect(crewOfCard(card({ taskId: 'pdf@tokyo' }), [theirs])).toBe('tokyo');
		expect(crewOfCard(card({ taskId: 'nowhere' }), [])).toBe(OWN_CREW);
	});
});

describe('deckOf', () => {
	it('shows a held task once, as its decision, including a second mate’s held task', () => {
		const held = question('upload');
		const theirs = onMate(question('share'), 'tokyo');
		const cards = [
			card({ id: 'upload:captain-hold', taskId: 'upload' }),
			card({
				id: 'tokyo:captain-hold',
				taskId: 'tokyo',
				secondMate: { id: 'tokyo', taskId: 'share', taskTitle: 'Share links' }
			})
		];
		const d = deckOf([held, theirs], NOW, of(cards));
		expect(d.needs.map((l) => [l.kind, l.crew])).toEqual([
			['decision', OWN_CREW],
			['decision', 'tokyo']
		]);
		// Answered or snoozed here, the decision leaves, and its task does not come back as a line.
		expect(deckOf([held, theirs], NOW, { shown: [], all: cards }).needs).toEqual([]);
		// Answered and left open past the grace, it shows on Decisions, but waits on Firstmate, not here.
		const left = cards.map((c) => ({
			...c,
			sent: {
				choice: 'approve' as const,
				picks: null,
				note: null,
				at: new Date(NOW - 3600_000).toISOString(),
				delivery: 'delivered',
				detail: null,
				requestId: 'r'
			}
		}));
		expect(deckOf([held, theirs], NOW, of(left)).needs).toEqual([]);
	});

	it('shows a green pull request as its merge call while the call is showing, else as its own line', () => {
		const pr = prGreen('chart');
		const merge = card({ id: 'chart:merge-pr', taskId: 'chart', kind: 'merge', key: 'merge-pr' });
		expect(deckOf([pr], NOW, of([merge])).needs.map((l) => l.key)).toEqual([
			'decision:chart:merge-pr'
		]);
		expect(deckOf([pr], NOW, { shown: [], all: [merge] }).needs.map((l) => l.key)).toEqual([
			'task:chart'
		]);
	});

	it('keeps a held task’s own line, with its ask, when the inbox cannot be read', () => {
		const d = deckOf([question('upload', 'Flag or everyone?')], NOW, null);
		expect(d.needs).toHaveLength(1);
		expect(d.needs[0]).toMatchObject({ kind: 'task', text: 'Flag or everyone?' });
	});

	it('leaves out what Firstmate is settling itself, and decisions outside the scoped project', () => {
		const d = deckOf(
			[],
			NOW,
			of([
				card({ id: 'a', owner: 'firstmate' }),
				card({ id: 'b', projectId: 'other' }),
				card({ id: 'c', projectId: 'lumen' })
			]),
			'lumen'
		);
		expect(d.needs.map((l) => l.key)).toEqual(['decision:c']);
	});

	it('orders Needs you: decisions, failed steps, then reviews and calls; reviews name the work', () => {
		const deployed = taskSummary('ship', 'landed', {
			shortTitle: 'Quota page',
			mergedAt: minsAgo(30),
			passage: {
				track: 'ship',
				steps: [
					{
						key: 'landed',
						label: 'Landed',
						short: 'Landed',
						state: 'done',
						note: null,
						column: 'landed',
						evidence: [],
						failed: false
					},
					{
						key: 'deployed',
						label: 'Deployed',
						short: 'Deploy',
						state: 'current',
						note: null,
						column: 'deployed',
						evidence: [],
						failed: true
					}
				],
				current: 1,
				basis: '',
				custom: false,
				live: null,
				link: null,
				checks: []
			}
		});
		const pr = { ...prGreen('chart'), shortTitle: 'Fleet chart' };
		const d = deckOf([pr, deployed], NOW, of([card({ id: 'q', taskId: 'other' })]));
		expect(d.needs.map((l) => [l.key, l.text])).toEqual([
			['decision:q', 'Flag or everyone?'],
			['task:ship', 'Quota page'],
			['task:chart', 'Fleet chart']
		]);
		// A failed deploy is not also a landed line.
		expect(d.landed).toEqual([]);
	});

	it('sorts the rest into Firstmate’s questions, under way, up next and landed', () => {
		const asking = taskSummary('ask', 'with-firstmate', {
			attention: { kind: 'decision', owner: 'firstmate', text: 'CSV or JSON?', url: null }
		});
		const d = deckOf(
			[
				asking,
				taskSummary('build', 'working', {
					activity: { text: 'x', at: minsAgo(3), source: 'status' }
				}),
				taskSummary('later', 'queued'),
				taskSummary('done', 'landed', { mergedAt: minsAgo(60) }),
				taskSummary('drop', 'closed')
			],
			NOW,
			of([])
		);
		expect(d.withFirstmate.map((l) => l.text)).toEqual(['CSV or JSON?']);
		expect(d.under.map((l) => [l.key, l.at])).toEqual([['task:build', minsAgo(3)]]);
		expect(d.next.map((l) => l.key)).toEqual(['task:later']);
		expect(d.landed.map((l) => [l.key, l.at])).toEqual([['task:done', minsAgo(60)]]);
	});
});

describe('byCrew', () => {
	const crews = crewsOf([mate('tokyo', 'box'), mate('paris', null)]);
	const d = deckOf(
		[taskSummary('own', 'working'), onMate(taskSummary('pdf', 'working'), 'paris')],
		NOW,
		of([])
	);

	it('groups lines by crew in crew order, leaving out crews with none', () => {
		expect(byCrew(d.under, crews, ALL_CREWS).map((g) => [g.crew.id, g.lines.length])).toEqual([
			[OWN_CREW, 1],
			['paris', 1]
		]);
	});

	it('keeps the picked crew even when it has nothing here', () => {
		expect(byCrew(d.under, crews, 'tokyo').map((g) => [g.crew.id, g.lines.length])).toEqual([
			['tokyo', 0]
		]);
	});
});

describe('deckSections', () => {
	const review = prGreen('chart');
	const asking = taskSummary('ask', 'with-firstmate', {
		attention: { kind: 'decision', owner: 'firstmate', text: 'CSV or JSON?', url: null }
	});
	const d = deckOf(
		[
			taskSummary('shipped', 'landed', { mergedAt: minsAgo(30) }),
			taskSummary('later', 'queued'),
			onMate(taskSummary('pdf', 'working'), 'paris'),
			taskSummary('own', 'working'),
			asking,
			review
		],
		NOW,
		of([card({ id: 'q:captain-hold', taskId: 'q' })])
	);

	it('lists Needs you first (calls, then work waiting on the captain, then Firstmate’s questions), then Under way, then Landed', () => {
		const s = deckSections(d, ALL_CREWS);
		expect(s.map((x) => [x.id, x.label, x.count])).toEqual([
			['needs', 'Needs you', 2],
			['under', 'Under way', 2],
			['landed', 'Landed', 1]
		]);
		expect(s[0].lines.map((l) => l.key)).toEqual([
			'decision:q:captain-hold',
			'task:chart',
			'task:ask'
		]);
		expect(s[1].lines.map((l) => l.key)).toEqual(['task:pdf@paris', 'task:own']);
		expect(s[1].next.map((l) => l.key)).toEqual(['task:later']);
		expect(s[2].lines.map((l) => l.key)).toEqual(['task:shipped']);
	});

	it('keeps each section to the crew picked', () => {
		const s = deckSections(d, 'paris');
		expect(s.map((x) => x.lines.map((l) => l.key))).toEqual([[], ['task:pdf@paris'], []]);
		expect(s[0].count).toBe(0);
	});
});

describe('crewmateOf', () => {
	const line = (t: TaskSummary) => deckOf([t], NOW, null);
	it('makes a crewmember jump only while its line waits on the captain', () => {
		expect(crewmateOf(line(prGreen('chart')).needs[0]).pose).toBe('hail');
		const hold = deckOf(
			[question('q', 'Flag?')],
			NOW,
			of([card({ id: 'q:captain-hold', taskId: 'q' })])
		);
		expect(crewmateOf(hold.needs[0])).toMatchObject({ pose: 'hail', label: DECISION_STATE.label });
		const asking = taskSummary('ask', 'with-firstmate', {
			attention: { kind: 'decision', owner: 'firstmate', text: 'CSV?', url: null }
		});
		expect(crewmateOf(line(asking).withFirstmate[0]).pose).toBe('idle');
	});

	it('poses the rest from how the work stands, its state’s words as its label', () => {
		const busy = crewmateOf(line(taskSummary('b', 'working', { busy: true })).under[0]);
		expect(busy).toMatchObject({ pose: 'working', label: 'Working' });
		expect(crewmateOf(line(taskSummary('i', 'working', { busy: false })).under[0]).pose).toBe(
			'idle'
		);
		expect(crewmateOf(line(taskSummary('f', 'failed')).under[0]).pose).toBe('fail');
		expect(crewmateOf(line(taskSummary('s', 'blocked')).under[0]).pose).toBe('fail');
		expect(
			crewmateOf(line(taskSummary('l', 'landed', { mergedAt: minsAgo(5) })).landed[0]).pose
		).toBe('done');
	});

	it('gives a worker the same look wherever it shows', () => {
		const a = crewmateOf(line(taskSummary('same', 'working')).under[0]).look;
		const b = crewmateOf(line(prGreen('same')).needs[0]).look;
		expect(a).toBe(b);
	});
});

describe('a line’s state and age', () => {
	it('says what is wrong or whose turn it is, in words', () => {
		expect(lineState(taskSummary('a', 'blocked')).label).toBe('Stuck');
		expect(lineState(taskSummary('a', 'lost')).label).toBe('Not responding');
		expect(lineState(prGreen('a')).label).toBe('Your review');
		expect(lineState(question('a')).label).toBe('Your call');
		expect(lineState(taskSummary('a', 'working', { busy: true })).label).toBe('Working');
		expect(lineState(taskSummary('a', 'queued')).label).toBe('Queued');
	});

	it('a task whose call waits in a hold of its own is the captain’s call too', () => {
		const held = taskSummary('a', 'waiting', {
			passage: {
				...taskSummary('a', 'waiting').passage,
				steps: [
					{ ...taskSummary('a', 'waiting').passage.steps[0], label: 'Your call', column: 'review' }
				],
				current: 0
			}
		});
		expect(lineState(held)).toEqual({ label: 'Your call', icon: 'flag', tone: 'sea' });
	});

	it('draws each state as its nautical icon', () => {
		const step = (label: string, failed = false) =>
			({
				passage: { ...taskSummary('x', 'working').passage, steps: [{ label, failed }] }
			}) as Partial<TaskSummary>;
		const running = {
			step: 'review',
			label: 'Review',
			startedAt: null,
			round: null,
			steps: [{ key: 'review', label: 'Review', state: 'running' }],
			outcome: 'running',
			gate: null,
			answered: false,
			roundStartedAt: null,
			ci: null,
			observedAt: null
		} as unknown as TaskSummary['pipeline'];
		const states = [
			taskSummary('a', 'working', { busy: true }),
			taskSummary('a', 'working'),
			taskSummary('a', 'working', { busy: true, pipeline: running }),
			taskSummary('a', 'working', { pipeline: running }),
			taskSummary('a', 'working', {
				busy: true,
				addressingReview: true,
				runs: { current: 2 },
				...step('Building')
			} as Partial<TaskSummary>),
			taskSummary('a', 'working', { addressingReview: true }),
			taskSummary('a', 'lost'),
			taskSummary('a', 'blocked'),
			taskSummary('a', 'working', step('Checks', true)),
			taskSummary('a', 'failed'),
			prGreen('a'),
			{
				...prGreen('a'),
				attention: { ...prGreen('a').attention!, approved: true }
			},
			question('a'),
			taskSummary('a', 'needs-review', {
				attention: { kind: 'review', owner: 'reviewers', text: '', url: null }
			}),
			taskSummary('a', 'with-firstmate'),
			taskSummary('a', 'queued'),
			taskSummary('a', 'landed')
		].map((t) => {
			const s = lineState(t);
			return `${s.label} → ${s.icon} (${s.tone})`;
		});
		expect([...states, `${DECISION_STATE.label} → ${DECISION_STATE.icon} (decision)`])
			.toMatchInlineSnapshot(`
				[
				  "Working → sailing (busy)",
				  "Idle → anchored (muted)",
				  "Checks: Review → lighthouse (busy)",
				  "Checks: Review → lighthouse (muted)",
				  "Run 2 · Building → sailing (busy)",
				  "Changes requested → anchored (muted)",
				  "Not responding → becalmed (warning)",
				  "Stuck → aground (danger)",
				  "Checks failed → danger (danger)",
				  "Failed → danger (danger)",
				  "Your review → flag (sea)",
				  "Your merge → flag (sea)",
				  "Your call → flag (sea)",
				  "With reviewers → spyglass (muted)",
				  "Firstmate deciding → compass (warning)",
				  "Queued → buoy (quiet)",
				  "Landed → moored (success)",
				  "Your call → flag (decision)",
				]
			`);
	});

	it('shortens the age for the line’s right-hand column', () => {
		expect(shortAge(minsAgo(0.5), NOW)).toBe('now');
		expect(shortAge(minsAgo(18), NOW)).toBe('18m');
		expect(shortAge(minsAgo(130), NOW)).toBe('2h');
		expect(shortAge(minsAgo(60 * 50), NOW)).toBe('2d');
		expect(shortAge(null, NOW)).toBe('');
	});
});
