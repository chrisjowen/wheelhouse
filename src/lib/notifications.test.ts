import { describe, expect, it } from 'vitest';
import {
	aboutTask,
	byTask,
	decide,
	fleetAlerts,
	fleetMessage,
	fleetSummary,
	handFleet,
	handNote,
	markYours,
	mentionsTo,
	parseNotification,
	parseNotifyCommand,
	replyTarget,
	ruleNotification,
	senderRows,
	startedTask,
	wordsOf,
	type FleetNotification,
	type NotifyRule
} from './notifications';

const NOW = 1_797_000_000_000;

const raw = (over: Record<string, unknown> = {}) => ({
	id: 'ntf_3x8k2m9q4w7e',
	seq: 9,
	kind: 'review',
	title: 'Tom asks for your review',
	body: 'Shareable album links',
	source: {
		type: 'ship',
		member: { id: 'u1', name: 'Tom Reyes', login: 'tom' },
		ship: { id: 'm1', name: 'tom-mbp' },
		event: { id: 'fm-1', kind: 'ship.pr.raised', cursor: 4128 },
		via: 'rule',
		rule: { id: 'r_7d2k', name: 'PRs on tidepool → fleet review' }
	},
	about: {
		pr: {
			url: 'https://github.com/example/tidepool/pull/41',
			repo: 'example/tidepool',
			number: 41
		}
	},
	to: { fleet: true },
	actions: [
		{ kind: 'hand_to_firstmate', label: 'Hand to Firstmate' },
		{ kind: 'open', label: 'Open PR', href: 'javascript:alert(1)' }
	],
	at: NOW - 60_000,
	expiresAt: NOW + 86_400_000,
	state: 'open',
	stateAt: NOW - 60_000,
	task: null,
	...over
});

const n = (over: Record<string, unknown> = {}) => parseNotification(raw(over), 'acme')!;

describe('parseNotification', () => {
	it('reads Fleetyard’s shape, in the fleet it came through', () => {
		const got = n();
		expect(got).toMatchObject({ id: 'ntf_3x8k2m9q4w7e', fleet: 'acme', kind: 'review', seq: 9 });
		expect(got.source.rule?.name).toBe('PRs on tidepool → fleet review');
		expect(got.about.pr?.number).toBe(41);
	});

	it('drops an action that opens anything but a web or Wheelhouse address', () => {
		expect(n().actions.map((a) => a.kind)).toEqual(['hand_to_firstmate']);
	});

	it('is not one without an id, a kind it knows, a source or a title', () => {
		expect(parseNotification(raw({ kind: 'shout' }), 'acme')).toBeNull();
		expect(parseNotification(raw({ title: '' }), 'acme')).toBeNull();
		expect(parseNotification(raw({ source: { type: 'satellite' } }), 'acme')).toBeNull();
		expect(parseNotification(raw({ id: 'x' }), 'acme')).toBeNull();
	});

	it('reads a review loop request card and the verdict it brings back', () => {
		const about = {
			pr: {
				url: 'https://github.com/example/tidepool/pull/41',
				repo: 'example/tidepool',
				number: 41
			},
			review_request: {
				id: 'rrq_4kx9tqa2mn7w',
				url: 'https://gw.example/fleets/acme/review-requests/rrq_4kx9tqa2mn7w'
			}
		};
		const ask = n({ about });
		expect(ask.about.reviewRequest).toEqual({
			id: 'rrq_4kx9tqa2mn7w',
			url: 'https://gw.example/fleets/acme/review-requests/rrq_4kx9tqa2mn7w'
		});
		expect(wordsOf(ask).chip).toBe('asks you to review their PR');
		const verdict = n({
			kind: 'verdict',
			about,
			review: {
				kind: 'pr',
				verdict: 'changes',
				reviewer: { id: 'u2', name: 'Priya Shah', login: 'priya' },
				summary: 'Rounding is off.',
				notes: [{ body: 'Round once.', path: 'src/total.ts', line: 42 }, { body: '' }],
				github: {
					posted: true,
					url: 'https://github.com/example/tidepool/pull/41#pullrequestreview-1'
				},
				request: 'rrq_4kx9tqa2mn7w'
			}
		});
		expect(verdict.review).toBeUndefined();
		expect(verdict.prReview).toMatchObject({
			verdict: 'changes',
			reviewer: { name: 'Priya Shah', login: 'priya' },
			notes: [{ body: 'Round once.', path: 'src/total.ts', line: 42 }],
			github: { posted: true },
			request: 'rrq_4kx9tqa2mn7w'
		});
		expect(wordsOf(verdict).chip).toBe('verdict on your PR');
		// As this Wheelhouse keeps it, read again.
		expect(parseNotification(JSON.parse(JSON.stringify(verdict)), 'acme')?.prReview).toEqual(
			verdict.prReview
		);
		expect(parseNotification(JSON.parse(JSON.stringify(ask)), 'acme')?.about.reviewRequest).toEqual(
			ask.about.reviewRequest
		);
	});
});

describe('the rail', () => {
	const tasks = [
		{
			id: 'tp-share',
			title: 'Shareable album links',
			shortTitle: 'Share links',
			projectId: 'tidepool',
			pr: { url: 'https://github.com/example/tidepool/pull/41' }
		}
	];
	const list: FleetNotification[] = [
		n(),
		n({
			id: 'ntf_aaaaaaaaaaaa',
			kind: 'question',
			at: NOW - 30_000,
			about: {},
			source: { ...raw().source, member: { id: 'u2', name: 'Priya Nair', login: 'priya' } }
		}),
		n({ id: 'ntf_bbbbbbbbbbbb', state: 'dismissed', about: {} }),
		n({
			id: 'ntf_cccccccccccc',
			kind: 'alert',
			about: {},
			source: {
				type: 'source',
				source: { id: 'src_1', name: 'tidepool repo', preset: 'github' },
				event: null,
				via: 'rule'
			}
		})
	];

	it('marks a notification about one of the captain’s PRs as theirs, with that task', () => {
		const mine = markYours(list, tasks);
		expect(mine[0].about).toMatchObject({ yours: true, task: { id: 'tp-share' } });
		expect(mine[1].about.yours).toBeUndefined();
	});

	it('groups the open ones by who sent them, newest first, leaving the captain’s own task’s out', () => {
		const rows = senderRows(markYours(list, tasks), NOW);
		expect(rows.map((r) => [r.sender.key, r.open])).toEqual([
			['m:priya', 1],
			['s:src_1', 1]
		]);
		expect(rows[1].sender).toMatchObject({ name: 'tidepool repo', sub: 'GitHub', type: 'source' });
		expect(byTask(markYours(list, tasks), NOW).get('tp-share')?.length).toBe(1);
	});

	it('counts what is open, and what asks something of the captain', () => {
		expect(fleetSummary(list, NOW)).toMatchObject({ open: 3, asking: 3 });
		expect(fleetSummary([n({ expiresAt: NOW - 1 })], NOW).open).toBe(0);
	});
});

describe('Hand to Firstmate', () => {
	it('tells Firstmate who sent it, what about and what to do', () => {
		const note = handNote(n());
		expect(note).toContain('Tom Reyes (their ship tom-mbp)');
		expect(note).toContain('PR: https://github.com/example/tidepool/pull/41');
		expect(note).toContain('draft the review');
		expect(note).toContain('ntf_3x8k2m9q4w7e');
	});

	it('finds the task Firstmate’s reply names', () => {
		const tasks = [
			{ id: 'tp-review-41', title: 'Review tidepool#41' },
			{ id: 'tp', title: 'Short' }
		];
		expect(startedTask('Started tp-review-41 for it.', tasks)?.id).toBe('tp-review-41');
		expect(startedTask('Nothing started yet.', tasks)).toBeNull();
	});
});

describe('/notify', () => {
	it('sends a question, a blocker or a note, to the fleet, people or a team', () => {
		expect(parseNotifyCommand('/notify fleet does anyone still need v1?')).toMatchObject({
			ok: true,
			to: { fleet: true },
			kind: 'question'
		});
		expect(parseNotifyCommand('/notify chris I’m blocked on lumen')).toMatchObject({
			to: { people: ['chris'] },
			kind: 'waiting'
		});
		expect(parseNotifyCommand('/notify team:platform staging restarts at 6')).toMatchObject({
			to: { team: 'platform' },
			kind: 'note'
		});
	});

	it('is not a /notify without a message, and says why for a bad recipient', () => {
		expect(parseNotifyCommand('hello')).toBeNull();
		expect(parseNotifyCommand('/notify fleet')).toMatchObject({ ok: false });
		expect(parseNotifyCommand('/notify team:!! hi')).toMatchObject({ ok: false });
	});
});

describe('@ mentions in the chat', () => {
	it('sends to the fleet if any mention names it, else the people, and a team only alone', () => {
		expect(mentionsTo([{ people: ['maya'] }, { fleet: true }])).toEqual({ fleet: true });
		expect(mentionsTo([{ people: ['maya'] }, { people: ['jonas', 'maya'] }])).toEqual({
			people: ['maya', 'jonas']
		});
		expect(mentionsTo([{ team: 'platform' }])).toEqual({ team: 'platform' });
		expect(mentionsTo([{ team: 'platform' }, { people: ['maya'] }])).toBeNull();
		expect(mentionsTo([])).toBeNull();
	});

	it('titles a kind by the task, and a note (or no task) by its words', () => {
		expect(fleetMessage('review', 'have a look', 'Login page')).toEqual({
			title: 'Review: Login page',
			body: 'have a look'
		});
		expect(fleetMessage('note', 'Shipping today\nafter lunch', 'Login page')).toEqual({
			title: 'Shipping today',
			body: 'after lunch'
		});
		expect(fleetMessage('question', 'Anyone on v1?', null)).toEqual({
			title: 'Anyone on v1?',
			body: ''
		});
		expect(fleetMessage('note', '  ', 'Login page')).toBeNull();
	});

	it('attaches the task, and its PR when on GitHub', () => {
		expect(
			aboutTask({
				id: 'login',
				shortTitle: 'Login page',
				projectId: 'web',
				pr: { url: 'https://github.com/acme/web/pull/42' }
			})
		).toEqual({
			task: { id: 'login', title: 'Login page', project: 'web' },
			pr: {
				url: 'https://github.com/acme/web/pull/42',
				repo: 'acme/web',
				number: 42,
				title: 'Login page'
			}
		});
		expect(aboutTask({ id: 'x', shortTitle: 'X', projectId: 'unassigned', pr: null })).toEqual({
			task: { id: 'x', title: 'X' }
		});
	});

	it('goes to the fleet picked, the only team fleet, or the current one; else says which to pick', () => {
		const two = [
			{ slug: 'org_core', name: 'Core Wheelhouse' },
			{ slug: 'org_test', name: 'Test' }
		];
		expect(handFleet(two, 'org_test', null)).toEqual({ ok: true, slug: 'org_test' });
		expect(handFleet(two.slice(0, 1), null, 'chrisjowen')).toEqual({
			ok: true,
			slug: 'org_core'
		});
		expect(handFleet(two, null, 'org_core')).toEqual({ ok: true, slug: 'org_core' });
		// The captain's own fleet is current, and they are in two team fleets: which one?
		expect(handFleet(two, null, 'chrisjowen')).toEqual({
			ok: false,
			why: 'You are in 2 fleets (Core Wheelhouse, Test): pick the one to tell beside the mention.'
		});
		expect(handFleet(two, 'org_gone', 'org_core')).toEqual({
			ok: false,
			why: 'Name one of your fleets.'
		});
		expect(handFleet([], null, null)).toEqual({
			ok: false,
			why: 'This computer is in no team fleet yet.'
		});
	});
});

describe('rules', () => {
	const rule = (over: Partial<NotifyRule>): NotifyRule => ({
		id: 'r_1111',
		name: 'r',
		on: 'ship.pr.raised',
		projects: null,
		match: null,
		to: { fleet: true },
		as: 'review',
		send: 'auto',
		title: null,
		enabled: true,
		made: { via: 'settings', at: 1 },
		fired: 0,
		lastFiredAt: null,
		...over
	});
	const pr = {
		id: 'e1',
		kind: 'ship.pr.raised' as const,
		task: { id: 't1', title: 'Share links', project: 'tidepool' },
		pr: { url: 'https://github.com/example/tidepool/pull/41', repo: 'example/tidepool', number: 41 }
	};

	it('asks first for a PR no rule covers, and sends nothing for a merge', () => {
		expect(decide(pr, [])).toMatchObject({ send: 'ask', via: 'default', as: 'review' });
		expect(decide({ ...pr, kind: 'ship.pr.merged' }, [])).toBeNull();
	});

	it('takes a project’s rule before an all-projects one, and skips one switched off', () => {
		const all = rule({ id: 'r_all1', to: { team: 'everyone' }, made: { via: 'settings', at: 9 } });
		const tidepool = rule({ id: 'r_tp11', projects: ['tidepool'], made: { via: 'chat', at: 1 } });
		expect(decide(pr, [all, tidepool])?.rule?.id).toBe('r_tp11');
		expect(decide(pr, [all, { ...tidepool, enabled: false }])?.rule?.id).toBe('r_all1');
		expect(decide(pr, [{ ...tidepool, send: 'off' }])).toBeNull();
	});

	it('matches a step rule on its step only', () => {
		const step = { ...pr, kind: 'ship.task.step' as const, step: 'Landed' };
		const landed = rule({ on: 'ship.task.step', match: 'landed', as: 'fyi' });
		expect(decide(step, [landed])?.rule).toBe(landed);
		expect(decide({ ...step, step: 'Checks' }, [landed])).toBeNull();
	});

	it('makes the notification: its title, the task and PR, the event and the rule', () => {
		const d = decide(pr, [rule({ name: 'PRs → review' })])!;
		const out = ruleNotification(pr, d, 'wh-e1');
		expect(out).toMatchObject({
			clientId: 'wh-e1',
			kind: 'review',
			title: 'Review: Share links',
			about: { task: { id: 't1' }, pr: { number: 41 } },
			source: {
				via: 'rule',
				event: { id: 'e1', kind: 'ship.pr.raised' },
				rule: { name: 'PRs → review' }
			}
		});
		expect(out.actions?.map((a) => a.kind)).toEqual(['hand_to_firstmate', 'open', 'reply']);
	});
});

describe('fleet-alert blocks', () => {
	it('reads Firstmate’s proposal and takes it out of the words', () => {
		const got = fleetAlerts(
			'Here it is.\n\n```fleet-alert\nname: PRs on tidepool\non: ship.pr.raised\nprojects: tidepool\nto: fleet\nas: review\nsend: auto\n```'
		);
		expect(got.words).toBe('Here it is.');
		expect(got.alerts).toEqual([
			{
				name: 'PRs on tidepool',
				on: 'ship.pr.raised',
				projects: ['tidepool'],
				match: null,
				to: { fleet: true },
				as: 'review',
				send: 'auto',
				title: null
			}
		]);
	});

	it('leaves a block it can’t read as the code it is', () => {
		const text = '```fleet-alert\non: ship.pr.raised\nsecret: x\n```';
		expect(fleetAlerts(text)).toEqual({ words: text, alerts: [] });
		expect(fleetAlerts('```fleet-alert\non: ship.pr.raised\nas: health\n```').alerts).toEqual([]);
	});
});

describe('replyTarget', () => {
	it('replies to the person who sent it, by their login', () => {
		expect(replyTarget(n())).toEqual({ ok: true, login: 'tom', name: 'Tom' });
	});
	it('says why an event source, this computer or someone with no login has no one to reply to', () => {
		const source = n({
			source: {
				type: 'source',
				source: { id: 's1', name: 'tidepool repo', preset: 'github' },
				via: 'rule'
			}
		});
		expect(replyTarget(source)).toEqual({
			ok: false,
			why: 'Sent by tidepool repo (GitHub), not a person: no one to reply to.'
		});
		expect(replyTarget(n({ source: { ...raw().source, type: 'local' } })).ok).toBe(false);
		const nameless = n({
			source: { ...raw().source, member: { id: 'u1', name: 'Tom Reyes', login: null } }
		});
		expect(replyTarget(nameless)).toEqual({
			ok: false,
			why: 'Tom has no Fleetyard login to reply to.'
		});
	});
});
