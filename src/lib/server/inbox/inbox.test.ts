import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScriptAdapter } from '../firstmate/adapter';
import { parseFleetSnapshot, type FleetSnapshot } from '../firstmate/contracts';
import { LedgerReader } from '../firstmate/ledger';
import { deriveTasks } from '../firstmate/model';
import { Messenger } from '../store/messenger';
import { MessageStore } from '../store/store';
import {
	buildInbox,
	choiceOf,
	FindingsFiles,
	holdBody,
	holdTitle,
	recommendationIn,
	type InboxSources
} from './cards';
import { InboxService } from './service';
import { AnsweredLog } from './answered';
import { FollowingLog } from './following';
import {
	backlogRow,
	createFakeFirstmate,
	snapshotFixture,
	taskRow,
	type FakeFirstmate
} from '../../../../tests/helpers/fake-firstmate';
import type { BridgeMessage, Delivery } from '../../types';
import {
	ANSWER_GRACE_MS,
	answerText,
	awaitsAnswer,
	closeText,
	openCount,
	visibleCards
} from '../../inbox';
import { standing } from '../../decisionhome';

/*
 * Synthetic fixtures only: a made-up crew in a throwaway Firstmate home, with
 * status lines (as the fleet ledger carries them), findings files under
 * data/<task>/, and backlog rows held for the captain.
 */

const RUN = '01J9ZZZZZZZZZZZZZZZZZZZZZZ';
const KEY = `nm-${RUN}-review`;
const T0 = 1_793_000_000;

let fm: FakeFirstmate;
let stateDir: string;

beforeEach(() => {
	fm = createFakeFirstmate();
	stateDir = mkdtempSync(path.join(tmpdir(), 'wh-inbox-state-'));
});
afterEach(() => {
	fm.cleanup();
	rmSync(stateDir, { recursive: true, force: true });
});

const findingsPath = (task: string) => path.join(fm.root, 'data', task, `nm-${RUN}-findings.txt`);

function writeFindings(task: string, text: string) {
	mkdirSync(path.join(fm.root, 'data', task), { recursive: true });
	writeFileSync(findingsPath(task), text);
}

const FINDINGS = `id: archived-rows
severity: warning
file: src/export/csv.ts
line: 42
authority: ask-user
recommendation: FIX - leave archived rows out, as the spec says.
description: The export includes archived rows. The spec says only active rows are exported.

id: header-case
severity: error
file: src/export/header.ts
line: 7
authority: ask-user
description: Column headers are lower case, but the import tool expects title case.
`;

/**
 * A body as Firstmate's snapshot carries it (bin/fm-fleet-snapshot.sh): its
 * lines, trimmed and without blank ones, and an excerpt of them joined on one
 * line and cut to 240 characters.
 */
const snapshotBody = (lines: string[]) => {
	const body_lines = lines.map((l) => l.trim()).filter(Boolean);
	return { body_lines, body_excerpt: body_lines.join(' ').slice(0, 240) };
};

/** A made-up fleet: a review gate, a worker decision, a captain hold and a green PR. */
function fleet(
	opts: {
		open?: boolean;
		holdSet?: string | null;
		holdReason?: string;
		holdTitle?: string;
		holdBody?: string;
		/** The held task's body as Firstmate writes it, one entry per line. */
		holdLines?: string[];
		sent?: BridgeMessage[];
		keyless?: boolean;
	} = {}
) {
	const open = opts.open ?? true;
	const rows = [
		taskRow({
			id: 'demo-export',
			decisions: open
				? [
						{
							key: KEY,
							verb: 'needs-decision',
							summary: `ask-user findings=archived-rows,header-case file=${findingsPath('demo-export')}`
						}
					]
				: [],
			backlog: { title: 'demo: CSV export', repo: 'demo' }
		}),
		taskRow({
			id: 'demo-theme',
			decisions: [
				{
					key: 'theme-choice',
					verb: 'needs-decision',
					summary: 'Pick navy or slate for the dark theme. Recommendation: go ahead with navy.'
				},
				...(opts.keyless
					? [{ key: null, verb: 'needs-decision', summary: 'Keep the light theme as the default?' }]
					: [])
			],
			backlog: { title: 'demo: Dark theme', repo: 'demo' }
		}),
		taskRow({
			id: 'demo-board',
			decisions: [
				{ key: 'board-review', verb: 'needs-decision', summary: 'Board live - please review' }
			],
			backlog: { title: 'demo: Board', repo: 'demo' }
		}),
		taskRow({
			id: 'demo-search',
			pr: 'https://example.test/demo/pull/12',
			state: 'done',
			backlog: { title: 'demo: Search', repo: 'demo' }
		})
	];
	const records = [
		backlogRow('demo-billing', 'queued', {
			title: opts.holdTitle ?? 'demo: Billing provider',
			repo: 'demo',
			captain_actionable: true,
			hold_reason: opts.holdReason ?? 'Choose the billing provider before work starts.',
			hold_set:
				opts.holdSet === undefined ? new Date((T0 - 600) * 1000).toISOString() : opts.holdSet,
			...(opts.holdLines
				? snapshotBody(opts.holdLines)
				: {
						body_excerpt:
							opts.holdBody ?? 'Two providers fit. Recommendation: approve the cheaper one.'
					})
		})
	];
	const snapshot: FleetSnapshot = parseFleetSnapshot(
		JSON.stringify(snapshotFixture({ tasks: rows, backlog: { present: true, records } }, fm.root))
	);
	const ledger = new LedgerReader(path.join(fm.root, 'state', 'no-ledger.jsonl'));
	const line = (ts: number, task: string, state: string, key: string | null, text: string) =>
		ledger.ingest(JSON.stringify({ v: 1, ts, event: 'task.status', task, state, key, text }));
	line(
		T0,
		'demo-export',
		'needs-decision',
		KEY,
		`ask-user findings=archived-rows,header-case file=${findingsPath('demo-export')}`
	);
	line(
		T0 + 60,
		'demo-theme',
		'needs-decision',
		'theme-choice',
		'Pick navy or slate for the dark theme. Recommendation: go ahead with navy.'
	);
	line(T0 + 30, 'demo-board', 'note', null, 'preview http://127.0.0.1:5173/board');
	line(
		T0 + 35,
		'demo-board',
		'note',
		null,
		'Lavish board http://127.0.0.1:4387/session/ab12 is up'
	);
	line(T0 + 40, 'demo-board', 'needs-decision', 'board-review', 'Board live - please review');
	if (!open) line(T0 + 120, 'demo-export', 'resolved', KEY, 'answered: FIX both.');
	line(T0 + 50, 'demo-search', 'done', null, 'PR https://example.test/demo/pull/12 checks green');
	const tasks = deriveTasks(snapshot, {
		registry: [],
		thumbs: new Map(),
		ledger: ledger.state().tasks,
		sent: opts.sent,
		nowSeconds: T0 + 600
	}).tasks;
	return { snapshot, ledger, tasks };
}

function sources(
	f: ReturnType<typeof fleet>,
	messages: BridgeMessage[] = []
): Omit<InboxSources, 'findings'> {
	return {
		tasks: f.tasks,
		row: (id) => f.snapshot.tasks.find((t) => t.id === id) ?? null,
		backlog: (id) =>
			f.snapshot.tasks.find((t) => t.id === id)?.backlog ??
			f.snapshot.backlog.records.find((r) => r.id === id) ??
			null,
		ledger: (id) => f.ledger.task(id),
		messages,
		homeDir: fm.root
	};
}

describe('recommendations', () => {
	it('finds a recorded recommendation and the button it points at', () => {
		expect(recommendationIn('Pick one. Recommendation: go ahead with navy.')).toBe(
			'go ahead with navy'
		);
		expect(recommendationIn('Firstmate recommends: FIX it')).toBe('FIX it');
		expect(recommendationIn('We could recommend nothing here')).toBeNull();
		expect(choiceOf('FIX - leave them out')).toBe('fix');
		expect(choiceOf('KEEP as is')).toBe('approve');
		expect(choiceOf('DEFER to a follow-up')).toBe('skip');
		expect(choiceOf('go ahead with navy')).toBe('approve');
		expect(choiceOf('it depends')).toBeNull();
	});
});

describe('buildInbox', () => {
	it('builds one card per open question, the captain’s first', () => {
		writeFindings('demo-export', FINDINGS);
		const f = fleet();
		const files = new Map([[findingsPath('demo-export'), FINDINGS]]);
		const cards = buildInbox({ ...sources(f), findings: (_t, file) => files.get(file) ?? null });
		expect(cards.map((c) => [c.id, c.kind, c.owner])).toEqual([
			['demo-billing:captain-hold', 'hold', 'captain'],
			['demo-board:board-review', 'preview', 'captain'],
			['demo-search:merge-pr', 'merge', 'captain'],
			[`demo-export:${KEY}`, 'review', 'firstmate'],
			['demo-theme:theme-choice', 'decision', 'firstmate']
		]);
	});

	it('shows a review gate’s findings, where they are and the recommendation', () => {
		const f = fleet();
		const cards = buildInbox({ ...sources(f), findings: () => FINDINGS });
		const review = cards.find((c) => c.kind === 'review')!;
		expect(review.question).toBe('2 questions from the automated review');
		expect(review.taskTitle).toBe('CSV export');
		expect(review.projectId).toBe('demo');
		expect(review.askedAt).toBe(new Date(T0 * 1000).toISOString());
		expect(review.evidence.file).toBe(`nm-${RUN}-findings.txt`);
		expect(review.evidence.findings).toEqual([
			{
				id: 'archived-rows',
				summary: 'The export includes archived rows. The spec says only active rows are exported.',
				detail: null,
				where: 'src/export/csv.ts, line 42',
				serious: false
			},
			{
				id: 'header-case',
				summary: 'Column headers are lower case, but the import tool expects title case.',
				detail: null,
				where: 'src/export/header.ts, line 7',
				serious: true
			}
		]);
		expect(review.recommendation).toEqual({
			choice: 'fix',
			text: 'Leave archived rows out, as the spec says'
		});
		expect(review.options.map((o) => o.label)).toEqual(['Approve', 'Fix', 'Skip']);
	});

	it('keeps internals out: no home paths in the evidence', () => {
		const f = fleet();
		const cards = buildInbox({ ...sources(f), findings: () => null });
		const json = JSON.stringify(cards);
		expect(json).not.toContain(path.join(fm.root, 'data'));
		const review = cards.find((c) => c.kind === 'review')!;
		// An unreadable findings file still names each question by its id.
		expect(review.evidence.findings.map((x) => x.summary)).toEqual([
			'archived rows',
			'header case'
		]);
	});

	it('shows a captain hold with its reason, body and recommendation', () => {
		const cards = buildInbox({ ...sources(fleet()), findings: () => null });
		const hold = cards.find((c) => c.kind === 'hold')!;
		expect(hold.question).toBe('Choose the billing provider before work starts.');
		expect(hold.evidence.text).toBe('Two providers fit. Recommendation: approve the cheaper one.');
		expect(hold.recommendation).toEqual({ choice: 'approve', text: 'The cheaper one' });
	});

	it('drops the merge call once the captain asks for changes, until the PR is ready again', () => {
		const merge = buildInbox({ ...sources(fleet()), findings: () => null }).find(
			(c) => c.kind === 'merge'
		)!;
		const sent: BridgeMessage[] = [
			{
				requestId: 'fix-1',
				text: answerText(merge, 'fix', 'Rename the search box'),
				taskId: 'demo-search',
				submittedAt: new Date((T0 + 100) * 1000).toISOString(),
				delivery: 'delivered',
				deliveryDetail: null,
				acknowledged: true,
				noteId: null,
				reply: null
			}
		];
		const f = fleet({ sent });
		const cards = buildInbox({ ...sources(f, sent), findings: () => null });
		expect(cards.some((c) => c.kind === 'merge')).toBe(false);
		const t = f.tasks.find((x) => x.id === 'demo-search')!;
		expect(t.statusLabel).toBe('Run 2 · Building');
		expect(t.runs?.runs[1].changes.map((i) => i.text)).toEqual(['Rename the search box']);
	});

	it('shows a merge call with its pull request and green checks', () => {
		const cards = buildInbox({ ...sources(fleet()), findings: () => null });
		const merge = cards.find((c) => c.kind === 'merge')!;
		expect(merge.question).toBe('Merge pull request #12? Its checks are green.');
		expect(merge.evidence.pr).toEqual({ url: 'https://example.test/demo/pull/12', number: 12 });
		expect(merge.evidence.checks).toBe('green');
		expect(merge.recommendation).toBeNull();
	});

	it('shows a preview sign-off with its preview and Request changes in place of Fix', () => {
		const cards = buildInbox({ ...sources(fleet()), findings: () => null });
		const preview = cards.find((c) => c.kind === 'preview')!;
		expect(preview).toMatchObject({
			id: 'demo-board:board-review',
			owner: 'captain',
			askedAt: new Date((T0 + 40) * 1000).toISOString()
		});
		expect(preview.evidence.preview).toBe('http://127.0.0.1:5173/board');
		// Where it is, from the task's own status lines: its preview (checked as the task's) and its board.
		expect(preview.evidence.previewTask).toBe('demo-board');
		expect(preview.evidence.board).toBe('http://127.0.0.1:4387/session/ab12');
		expect(preview.options.map((o) => o.label)).toEqual(['Approve', 'Request changes', 'Skip']);
	});

	it('dates a hold from its hold-set stamp, and shows a re-hold with the same reason as unanswered', () => {
		const message = (text: string): BridgeMessage => ({
			requestId: 'inbox-h1',
			text,
			taskId: 'demo-billing',
			submittedAt: new Date((T0 + 300) * 1000).toISOString(),
			delivery: 'delivered',
			deliveryDetail: null,
			acknowledged: true,
			noteId: 'n1',
			reply: null
		});
		const first = buildInbox({ ...sources(fleet()), findings: () => null }).find(
			(c) => c.kind === 'hold'
		)!;
		expect(first.askedAt).toBe(new Date((T0 - 600) * 1000).toISOString());
		const skipped = message(answerText(first, 'skip', null));
		const same = buildInbox({ ...sources(fleet(), [skipped]), findings: () => null });
		expect(same.find((c) => c.kind === 'hold')!.sent).toMatchObject({ choice: 'skip' });
		const rehold = fleet({ holdSet: new Date((T0 + 900) * 1000).toISOString() });
		const later = buildInbox({ ...sources(rehold, [skipped]), findings: () => null });
		expect(later.find((c) => c.kind === 'hold')!.sent).toBeNull();
	});

	it('without a hold-set stamp, neither dates a hold from its filing date nor matches an answer to another hold', () => {
		const unstamped = fleet({ holdSet: null });
		const first = buildInbox({ ...sources(unstamped), findings: () => null }).find(
			(c) => c.kind === 'hold'
		)!;
		expect(first.askedAt).toBeNull();
		const skipped: BridgeMessage = {
			requestId: 'inbox-h2',
			text: answerText(first, 'skip', null),
			taskId: 'demo-billing',
			submittedAt: new Date((T0 + 300) * 1000).toISOString(),
			delivery: 'delivered',
			deliveryDetail: null,
			acknowledged: true,
			noteId: 'n2',
			reply: null
		};
		const same = buildInbox({ ...sources(unstamped, [skipped]), findings: () => null });
		expect(same.find((c) => c.kind === 'hold')!.sent).toMatchObject({ choice: 'skip' });
		const rehold = fleet({
			holdSet: null,
			holdReason: 'Confirm the billing contract terms first.'
		});
		const later = buildInbox({ ...sources(rehold, [skipped]), findings: () => null });
		expect(later.find((c) => c.kind === 'hold')!.sent).toBeNull();
	});

	it('keeps the recommendation out of the question text', () => {
		const cards = buildInbox({ ...sources(fleet()), findings: () => null });
		const theme = cards.find((c) => c.key === 'theme-choice')!;
		expect(theme.question).toBe('Pick navy or slate for the dark theme.');
		expect(theme.recommendation).toEqual({ choice: 'approve', text: 'Go ahead with navy' });
	});

	it('drops a question once its key resolves in the status log', () => {
		const cards = buildInbox({ ...sources(fleet({ open: false })), findings: () => null });
		expect(cards.some((c) => c.taskId === 'demo-export')).toBe(false);
	});

	it('marks a card sent from the captain’s answer, but not an answer from before it was asked', () => {
		const message = (submittedAt: string, text: string): BridgeMessage => ({
			requestId: 'inbox-1',
			text,
			taskId: 'demo-theme',
			submittedAt,
			delivery: 'delivered',
			deliveryDetail: null,
			acknowledged: true,
			noteId: 'n1',
			reply: null
		});
		const answer = [
			'Decision inbox answer (decision).',
			'Decision key: theme-choice',
			'Question: Pick navy or slate for the dark theme.',
			'Answer: Fix - x'
		].join('\n');
		const before = new Date((T0 - 60) * 1000).toISOString();
		const after = new Date((T0 + 120) * 1000).toISOString();
		const stale = buildInbox({
			...sources(fleet(), [message(before, answer)]),
			findings: () => null
		});
		expect(stale.find((c) => c.key === 'theme-choice')!.sent).toBeNull();
		const sent = buildInbox({
			...sources(fleet(), [message(after, answer)]),
			findings: () => null
		});
		expect(sent.find((c) => c.key === 'theme-choice')!.sent).toMatchObject({
			choice: 'fix',
			delivery: 'delivered'
		});
	});

	it('keeps a card waiting, with the reason, when an uncertain answer later fails', () => {
		const answer = [
			'Decision inbox answer (decision).',
			'Decision key: theme-choice',
			'Question: Pick navy or slate for the dark theme.',
			'Answer: Approve - x'
		].join('\n');
		const message = (delivery: Delivery, deliveryDetail: string | null): BridgeMessage => ({
			requestId: 'inbox-2',
			text: answer,
			taskId: 'demo-theme',
			submittedAt: new Date((T0 + 120) * 1000).toISOString(),
			delivery,
			deliveryDetail,
			acknowledged: false,
			noteId: null,
			reply: null
		});
		const build = (m: BridgeMessage) =>
			buildInbox({ ...sources(fleet(), [m]), findings: () => null }).find(
				(c) => c.key === 'theme-choice'
			)!;
		const uncertain = build(message('uncertain', 'checking'));
		expect(awaitsAnswer(uncertain, Date.parse(uncertain.sent!.at))).toBe(false);
		const failed = build(message('failed', 'Firstmate did not take the message: exit 1'));
		expect(failed.sent).toMatchObject({
			choice: 'approve',
			delivery: 'failed',
			detail: 'Firstmate did not take the message: exit 1'
		});
		expect(awaitsAnswer(failed, Date.parse(failed.sent!.at))).toBe(true);
		// A worker's decision is Firstmate's to settle: it waits, but not in the captain's count.
		expect(openCount([failed], {}, Date.now())).toBe(0);
		expect(openCount([{ ...failed, owner: 'captain' }], {}, Date.now())).toBe(1);
	});
});

describe('an answer Firstmate has not closed', () => {
	const exportCard = (messages: BridgeMessage[] = [], open = true) =>
		buildInbox({ ...sources(fleet({ open }), messages), findings: () => null }).find(
			(c) => c.taskId === 'demo-export'
		);
	const answer = (delivery: Delivery): BridgeMessage => ({
		requestId: 'inbox-s1',
		text: answerText(exportCard()!, 'fix', null),
		taskId: 'demo-export',
		submittedAt: new Date((T0 + 120) * 1000).toISOString(),
		delivery,
		deliveryDetail: delivery === 'failed' ? 'Firstmate did not take the message: exit 1' : null,
		acknowledged: delivery === 'delivered',
		noteId: null,
		reply: null
	});
	const sentAt = (T0 + 120) * 1000;
	const within = sentAt + 60_000;
	const past = sentAt + ANSWER_GRACE_MS + 60_000;

	it('shows an unanswered question, waiting on the captain', () => {
		const card = { ...exportCard()!, owner: 'captain' as const };
		expect(card.sent).toBeNull();
		expect(awaitsAnswer(card, past)).toBe(true);
		expect(standing(card)).toBe('waiting');
		expect(openCount([card], {}, past)).toBe(1);
	});

	it('hides a delivered answer within the grace, while Firstmate closes it', () => {
		const card = { ...exportCard([answer('delivered')])!, owner: 'captain' as const };
		expect(card.sent).toMatchObject({ choice: 'fix', delivery: 'delivered' });
		expect(awaitsAnswer(card, within)).toBe(false);
		expect(visibleCards([card], {}, within).shown).toEqual([]);
		expect(openCount([card], {}, within)).toBe(0);
	});

	it('shows it again past the grace while the question is still open, waiting on Firstmate', () => {
		for (const delivery of ['delivered', 'saved-unannounced', 'uncertain'] as const) {
			const card = { ...exportCard([answer(delivery)])!, owner: 'captain' as const };
			expect(awaitsAnswer(card, past)).toBe(true);
			expect(visibleCards([card], {}, past).shown).toEqual([card]);
			expect(standing(card)).toBe('answered');
			// The captain has answered: it is not counted as waiting on them.
			expect(openCount([card], {}, past)).toBe(0);
		}
	});

	it('keeps a failed answer waiting on the captain, at once', () => {
		const card = { ...exportCard([answer('failed')])!, owner: 'captain' as const };
		expect(awaitsAnswer(card, within)).toBe(true);
		expect(standing(card)).toBe('waiting');
		expect(openCount([card], {}, within)).toBe(1);
	});

	it('drops the question once Firstmate resolves it, however long ago it was answered', () => {
		expect(exportCard([answer('delivered')], false)).toBeUndefined();
	});
});

describe('closing a question', () => {
	const closeMessage = (at: number, delivery: Delivery = 'delivered'): BridgeMessage => ({
		requestId: 'inbox-c1',
		text: [
			'Decision inbox close (decision).',
			'Decision key: theme-choice',
			'Question: Pick navy or slate for the dark theme.',
			'Close: x'
		].join('\n'),
		taskId: 'demo-theme',
		submittedAt: new Date(at * 1000).toISOString(),
		delivery,
		deliveryDetail: delivery === 'failed' ? 'Firstmate did not take the message: exit 1' : null,
		acknowledged: delivery === 'delivered',
		noteId: null,
		reply: null
	});
	const theme = (messages: BridgeMessage[]) =>
		buildInbox({ ...sources(fleet(), messages), findings: () => null }).find(
			(c) => c.key === 'theme-choice'
		);

	it('drops a card once the captain’s close is taken, before Firstmate’s record catches up', () => {
		expect(theme([closeMessage(T0 + 120)])).toBeUndefined();
		expect(theme([closeMessage(T0 + 120, 'uncertain')])).toBeUndefined();
	});

	it('keeps a card waiting, with the reason, when the close was not delivered', () => {
		const card = theme([closeMessage(T0 + 120, 'failed')])!;
		expect(card.sent).toMatchObject({ choice: 'close', delivery: 'failed' });
		expect(awaitsAnswer(card, Date.parse(card.sent!.at))).toBe(true);
	});

	it('shows the question again when it is raised after the close', () => {
		expect(theme([closeMessage(T0 - 60)])).toBeDefined();
	});
});

describe('FindingsFiles', () => {
	it('reads only files inside the task’s own data folder', async () => {
		writeFindings('demo-export', FINDINGS);
		const outside = path.join(fm.root, 'elsewhere.txt');
		writeFileSync(outside, FINDINGS);
		const files = new FindingsFiles(() => path.join(fm.root, 'data'));
		await files.load([
			{ taskId: 'demo-export', file: findingsPath('demo-export') },
			{ taskId: 'demo-export', file: outside },
			{ taskId: 'demo-theme', file: findingsPath('demo-export') }
		]);
		expect(files.get('demo-export', findingsPath('demo-export'))).toBe(FINDINGS);
		expect(files.get('demo-export', outside)).toBeNull();
		expect(files.get('demo-theme', findingsPath('demo-export'))).toBeNull();
	});
});

describe('InboxService', () => {
	async function service(f = fleet()) {
		writeFindings('demo-export', FINDINGS);
		const store = await MessageStore.open(path.join(stateDir, 'messages.json'), fm.root);
		const adapter = createScriptAdapter({ firstmateDir: fm.root, homeDir: fm.root });
		const messenger = new Messenger({ adapter, store });
		const inbox = new InboxService({
			sources: () => sources(f, messenger.view().messages),
			dataDir: () => path.join(fm.root, 'data'),
			messenger,
			unavailable: () => null
		});
		return { inbox, messenger };
	}
	const notes = () =>
		readFileSync(path.join(fm.root, 'note-stdin.log'), 'utf8')
			.trim()
			.split('\n')
			.map((l) => JSON.parse(l) as string);

	it('writes the answer to Firstmate through fm-inbox.sh note, naming task, key and option', async () => {
		const { inbox } = await service();
		const r = await inbox.answer('inbox-a1', {
			cardId: `demo-export:${KEY}`,
			choice: 'fix',
			note: 'Title case, please.'
		});
		expect(r).toMatchObject({ ok: true, created: true });
		expect(notes()).toEqual([
			[
				'Re: demo-export',
				'Decision inbox answer (review question).',
				'Task: demo-export (CSV export)',
				`Decision key: ${KEY}`,
				'Question: 2 questions from the automated review',
				'Answer: Fix - Have the worker fix it.',
				'Note: Title case, please.'
			].join('\n')
		]);
		const calls = readFileSync(path.join(fm.root, 'calls.log'), 'utf8');
		expect(calls).toContain('fm-inbox.sh [note] [--request-id] [inbox-a1] [--json] [-]');
		// The card now reads as sent, until the key resolves.
		const card = (await inbox.view()).cards.find((c) => c.id === `demo-export:${KEY}`)!;
		expect(card.sent).toMatchObject({ choice: 'fix', note: 'Title case, please.' });
	});

	it('closes a question: tells Firstmate to resolve its key, and the card leaves the stack', async () => {
		const { inbox } = await service();
		const before = (await inbox.view()).cards.find((c) => c.id === 'demo-theme:theme-choice')!;
		const r = await inbox.answer('inbox-c2', {
			cardId: 'demo-theme:theme-choice',
			choice: 'close',
			note: 'Settled in chat.'
		});
		expect(r).toMatchObject({ ok: true, created: true });
		expect(notes()).toEqual([`Re: demo-theme\n${closeText(before, 'Settled in chat.')}`]);
		expect(notes()[0]).toContain('Record it resolved on key theme-choice');
		const after = await inbox.view();
		expect(after.cards.some((c) => c.id === 'demo-theme:theme-choice')).toBe(false);
		expect(after.cards.some((c) => c.id === `demo-export:${KEY}`)).toBe(true);
	});

	it('dismisses a merge call and a captain hold too, asking Firstmate to record them closed', async () => {
		const { inbox } = await service();
		for (const cardId of ['demo-search:merge-pr', 'demo-billing:captain-hold']) {
			expect(
				await inbox.answer(`inbox-${cardId}`, {
					cardId,
					choice: 'close',
					note: 'No longer needed'
				})
			).toMatchObject({ ok: true });
		}
		const [merge, hold] = notes();
		expect(merge).toContain('Decision inbox dismiss (merge call).');
		expect(merge).toContain('leave the pull request unmerged');
		expect(hold).toContain('Decision key: demo-billing');
		expect(hold).toContain('Close the held task demo-billing as dismissed (not answered)');
		expect(hold).toContain('Reason: No longer needed');
		const ids = (await inbox.view()).cards.map((c) => c.id);
		expect(ids).not.toContain('demo-search:merge-pr');
		expect(ids).not.toContain('demo-billing:captain-hold');
	});

	it('dismisses a question Firstmate records without a key', async () => {
		const { inbox } = await service(fleet({ keyless: true }));
		const card = (await inbox.view()).cards.find((c) => c.id === 'demo-theme:open-2')!;
		expect(card).toMatchObject({ kind: 'decision', key: 'open-2' });
		expect(
			await inbox.answer('inbox-k1', { cardId: 'demo-theme:open-2', choice: 'close' })
		).toMatchObject({ ok: true });
		expect(notes()[0]).toContain('Record it closed so it leaves the open decisions');
		expect((await inbox.view()).cards.some((c) => c.id === 'demo-theme:open-2')).toBe(false);
	});

	it('repeats the original message for the same request id', async () => {
		const { inbox } = await service();
		const body = { cardId: 'demo-search:merge-pr', choice: 'approve' };
		await inbox.answer('inbox-r1', body);
		const again = await inbox.answer('inbox-r1', body);
		expect(again).toMatchObject({ ok: true, created: false });
		expect(notes()).toHaveLength(1);
		expect(notes()[0]).toContain('Pull request: https://example.test/demo/pull/12');
	});

	it('refuses a closed question, a bad choice and a long note without writing anything', async () => {
		const { inbox } = await service(fleet({ open: false }));
		expect(
			await inbox.answer('inbox-x1', { cardId: `demo-export:${KEY}`, choice: 'fix' })
		).toMatchObject({
			ok: false,
			status: 404
		});
		expect(
			await inbox.answer('inbox-x2', { cardId: 'demo-search:merge-pr', choice: 'merge' })
		).toMatchObject({ ok: false, status: 400 });
		expect(
			await inbox.answer('inbox-x3', {
				cardId: 'demo-search:merge-pr',
				choice: 'fix',
				note: 'x'.repeat(2001)
			})
		).toMatchObject({ ok: false, status: 413 });
		expect(
			await inbox.answer(null, { cardId: 'demo-search:merge-pr', choice: 'fix' })
		).toMatchObject({ ok: false, status: 400 });
		expect(() => readFileSync(path.join(fm.root, 'note-stdin.log'))).toThrow();
	});

	const GATEWAY =
		'Gateway design calls (report: data/wh-gateway-design/report.md). 1) Approach: A core gateway with outbound-only bot adapters (recommended) or C Claude Code channels only, no Wheelhouse work. 2) First channel: Discord (recommended) or Telegram. 3) WhatsApp: skip for now (recommended) or commit to the official Cloud API route with public webhook, dedicated number and templates.';

	it('shows the options a hold names as choices, with its report, and sends the picks', async () => {
		mkdirSync(path.join(fm.root, 'data', 'wh-gateway-design'), { recursive: true });
		writeFileSync(
			path.join(fm.root, 'data', 'wh-gateway-design', 'report.md'),
			'# Gateway design\n\nA is the smallest step.'
		);
		const { inbox } = await service(fleet({ holdReason: GATEWAY }));
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.choices?.intro).toBe('Gateway design calls');
		expect(hold.choices?.calls.map((c) => c.prompt)).toEqual([
			'Approach',
			'First channel',
			'WhatsApp'
		]);
		expect(hold.options[0].label).toBe('Send picks');
		expect(hold.evidence.report).toEqual({
			path: 'data/wh-gateway-design/report.md',
			url: '/api/inbox/report?card=demo-billing%3Acaptain-hold'
		});
		expect(await inbox.reportFile(hold.id)).toBe(
			path.join(fm.root, 'data', 'wh-gateway-design', 'report.md')
		);

		expect(
			await inbox.answer('inbox-p0', { cardId: hold.id, choice: 'approve', picks: { '2': '7' } })
		).toMatchObject({ ok: false, status: 400 });
		expect(
			await inbox.answer('inbox-p0', { cardId: hold.id, choice: 'approve', picks: ['A'] })
		).toMatchObject({ ok: false, status: 400 });
		const r = await inbox.answer('inbox-p1', {
			cardId: hold.id,
			choice: 'approve',
			picks: { '2': '2' },
			note: 'Telegram first, the team is there.'
		});
		expect(r).toMatchObject({ ok: true, created: true });
		const [sent] = notes();
		expect(sent).toContain('Answer: Send picks - Go ahead with the picks below.');
		expect(sent).toContain(
			'Picks: 1) Approach: A (core gateway with outbound-only bot adapters)  2) First channel: Telegram  3) WhatsApp: Skip for now'
		);
		expect(sent).toContain('Note: Telegram first, the team is there.');
		const after = (await inbox.view()).cards.find((c) => c.id === hold.id)!;
		expect(after.sent).toMatchObject({
			choice: 'approve',
			picks: expect.stringContaining('Telegram')
		});
	});

	const CALLS = [
		'Each has options and a recommendation. **D1 and D2 matter most.**',
		'| # | Question | Options | Recommendation |',
		'|---|---|---|---|',
		'| **D1** | Where do the rules live? | (a) Per workspace. (b) Per org. | **(a).** Simplest. |',
		'| **D2** | What bar makes a fact? | (a) 0.75. (b) Always a human. | **(a).** Keeps it moving. |',
		'| **D3** | Sticky once accepted? | (a) Sticky. (b) Live. | **(a).** No silent flips. |'
	];

	it('asks the calls a table in Firstmate’s note lists, and sends some, keeping the rest open', async () => {
		const reason =
			'Trust design has 3 calls. Accept all recommendations (recommended) / change some';
		const { inbox } = await service(
			fleet({
				holdReason: reason,
				holdTitle: 'Trust design: accept the 3 recommendations?',
				holdLines: ['Captain hold set: 2026-11-14T22:56:23Z', 'The design is ready.', ...CALLS]
			})
		);
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.title).toBe('Trust design: accept the 3 recommendations?');
		expect(hold.choices?.intro).toBe(reason);
		expect(hold.choices?.calls.map((c) => [c.id, c.key, c.why])).toEqual([
			['D1', true, 'Simplest.'],
			['D2', true, 'Keeps it moving.'],
			['D3', false, 'No silent flips.']
		]);
		expect(hold.options[0].label).toBe('Send picks');

		expect(
			await inbox.answer('inbox-t0', {
				cardId: hold.id,
				choice: 'approve',
				picks: {},
				partial: true
			})
		).toMatchObject({ ok: false, status: 400, error: 'Make a pick first.' });
		expect(
			await inbox.answer('inbox-t0', {
				cardId: hold.id,
				choice: 'approve',
				decided: 'x',
				partial: true
			})
		).toMatchObject({ ok: false, status: 400 });
		const r = await inbox.answer('inbox-t1', {
			cardId: hold.id,
			choice: 'approve',
			picks: { D2: 'b' },
			partial: true
		});
		expect(r).toMatchObject({ ok: true, created: true });
		const [sent] = notes();
		expect(sent).toContain(
			'Picks: D2) What bar makes a fact? b (Always a human)  Still open: D1, D3'
		);
		expect(sent).toContain('Partial: The captain answered only the calls above.');
	});

	it('asks the calls in the report it rests on, at the section it names, when its note lists none', async () => {
		mkdirSync(path.join(fm.root, 'data', 'demo-board'), { recursive: true });
		writeFileSync(
			path.join(fm.root, 'data', 'demo-board', 'report.md'),
			[
				'# Board',
				'## 8. Plan',
				'Later.',
				'## 9. Captain decisions',
				...CALLS,
				'## 10. Risks',
				'None.'
			].join('\n')
		);
		const { inbox } = await service(
			fleet({
				holdReason: 'Board design has 3 calls (report §9). Accept all (recommended) / change some',
				holdLines: ['Captain hold origin: demo-board', 'The board design is ready.']
			})
		);
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.evidence.docs[0]).toMatchObject({
			path: 'data/demo-board/report.md',
			kind: 'report'
		});
		expect(hold.choices?.calls.map((c) => c.id)).toEqual(['D1', 'D2', 'D3']);
		expect(hold.options[0].label).toBe('Send picks');
	});

	it('serves no report named by an absolute path outside Firstmate home, even when data/ has its name', async () => {
		mkdirSync(path.join(fm.root, 'data', 'seed'), { recursive: true });
		writeFileSync(path.join(fm.root, 'data', 'seed', 'report.md'), '# Firstmate seed');
		const { inbox } = await service(
			fleet({ holdReason: 'Pick (report: /elsewhere/proj/data/seed/report.md). A: one. B: two.' })
		);
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.evidence.report).toEqual({
			path: '/elsewhere/proj/data/seed/report.md',
			url: null
		});
		expect(await inbox.reportFile(hold.id)).toBeNull();
	});

	it('keeps approve and skip on a hold without options, and serves no report outside data/', async () => {
		const { inbox } = await service(
			fleet({ holdReason: 'Choose the billing provider (report: data/../secrets/report.md).' })
		);
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.choices).toBeNull();
		expect(hold.options.map((o) => o.label)).toEqual(['Approve', 'Fix', 'Skip']);
		// Named, but outside Firstmate's data folder: shown, never served.
		expect(hold.evidence.report).toEqual({ path: 'data/../secrets/report.md', url: null });
		expect(await inbox.reportFile(hold.id)).toBeNull();
		const missing = await service(
			fleet({ holdReason: 'Pick (report: data/nowhere/report.md). A: one. B: two.' })
		);
		const card = (await missing.inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(card.evidence.report).toEqual({ path: 'data/nowhere/report.md', url: null });
		expect(await missing.inbox.reportFile(card.id)).toBeNull();
		expect(await missing.inbox.reportFile('no-such-card')).toBeNull();
	});

	it('keeps approve, fix and skip on a hold whose prose names a recommendation without letters or numbers', async () => {
		const { inbox } = await service(
			fleet({
				holdReason:
					'Use Postgres (recommended) or SQLite for the store, and Redis or memcached for cache.'
			})
		);
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.choices).toBeNull();
		expect(hold.options.map((o) => o.label)).toEqual(['Approve', 'Fix', 'Skip']);
	});

	it('reports when answers cannot be sent', async () => {
		const inbox = new InboxService({
			sources: () => sources(fleet()),
			dataDir: () => path.join(fm.root, 'data'),
			messenger: null,
			unavailable: () => 'Messaging is off.'
		});
		const v = await inbox.view();
		expect(v).toMatchObject({ available: true, canAnswer: false, reason: 'Messaging is off.' });
		expect(
			await inbox.answer('inbox-z', { cardId: 'demo-search:merge-pr', choice: 'fix' })
		).toEqual({ ok: false, status: 503, error: 'Messaging is off.' });
	});
});

const GATEWAY_CALLS =
	'Gateway design calls. 1) Approach: A core gateway (recommended) or C channels only. 2) First channel: Discord (recommended) or Telegram.';

describe('InboxService answered log', () => {
	async function service(f = fleet()) {
		writeFindings('demo-export', FINDINGS);
		const store = await MessageStore.open(path.join(stateDir, 'messages.json'), fm.root);
		const adapter = createScriptAdapter({ firstmateDir: fm.root, homeDir: fm.root });
		const messenger = new Messenger({ adapter, store });
		const answered = await AnsweredLog.open(path.join(stateDir, 'answered.json'), fm.root);
		const inbox = new InboxService({
			sources: () => sources(f, messenger.view().messages),
			dataDir: () => path.join(fm.root, 'data'),
			messenger,
			unavailable: () => null,
			answered
		});
		return { inbox, answered };
	}

	it('records each answer and dismissal Firstmate takes, with the question, for the chat', async () => {
		const { inbox } = await service();
		const before = (await inbox.view()).cards.find((c) => c.id === `demo-export:${KEY}`)!;
		expect((await inbox.view()).answered).toEqual([]);
		await inbox.answer('inbox-a1', {
			cardId: `demo-export:${KEY}`,
			choice: 'fix',
			note: 'Title case, please.'
		});
		await inbox.answer('inbox-c1', { cardId: 'demo-theme:theme-choice', choice: 'close' });
		const v = await inbox.view();
		expect(v.answered).toHaveLength(2);
		expect(v.answered?.[0]).toMatchObject({
			requestId: 'inbox-a1',
			cardId: `demo-export:${KEY}`,
			taskId: 'demo-export',
			taskTitle: before.taskTitle,
			kind: 'review',
			key: KEY,
			question: before.question,
			askedAt: before.askedAt,
			choice: 'fix',
			label: 'Fix',
			picks: null,
			note: 'Title case, please.',
			delivery: 'delivered'
		});
		expect(v.answered?.[1]).toMatchObject({ choice: 'close', label: 'Dismiss', note: null });
	});

	it('sends a fix without a note with its discussion and persists every turn', async () => {
		const { inbox, answered } = await service();
		const cardId = `demo-export:${KEY}`;
		const discussion = [
			{ speaker: 'captain' as const, text: 'The mobile layout is too cramped.' },
			{ speaker: 'firstmate' as const, text: 'I can give the controls more room.' },
			{ speaker: 'captain' as const, text: 'Tell Firstmate to keep the current navigation.' }
		];
		await inbox.answer('inbox-d1', {
			cardId,
			choice: 'fix',
			discussion: { turns: discussion, omitted: false }
		});

		const note = JSON.parse(
			readFileSync(path.join(fm.root, 'note-stdin.log'), 'utf8').trim()
		) as string;
		expect(note).toContain('Answer: Fix - Have the worker fix it.');
		expect(note).not.toContain('Note:');
		expect(note).toContain(
			[
				'Discussion:',
				'',
				'Captain:',
				'The mobile layout is too cramped.',
				'',
				'Firstmate/worker:',
				'I can give the controls more room.',
				'',
				'Captain:',
				'Tell Firstmate to keep the current navigation.'
			].join('\n')
		);
		expect(answered.list()[0]).toMatchObject({ note: null, discussion });
		const recovered = await AnsweredLog.open(answered.file, fm.root);
		expect(recovered.list()[0]).toMatchObject({ discussion, note: null });
	});

	it('records the picks an approval carries, once per request id', async () => {
		const { inbox, answered } = await service(fleet({ holdReason: GATEWAY_CALLS }));
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.choices).not.toBeNull();
		const body = { cardId: hold.id, choice: 'approve' };
		await inbox.answer('inbox-p1', body);
		await inbox.answer('inbox-p1', body);
		expect(answered.list()).toHaveLength(1);
		expect(answered.list()[0]).toMatchObject({
			label: 'Send picks',
			question: hold.title
		});
		expect(answered.list()[0].picks).toContain('Discord');
	});

	it('records nothing for an answer that is refused', async () => {
		const { inbox, answered } = await service(fleet({ open: false }));
		await inbox.answer('inbox-x1', { cardId: `demo-export:${KEY}`, choice: 'fix' });
		await inbox.answer('inbox-x2', { cardId: 'demo-search:merge-pr', choice: 'merge' });
		expect(answered.list()).toEqual([]);
	});
});

describe('a held decision', () => {
	const STAMPS = ['Captain hold set: 2026-11-14T22:56:23Z', 'Captain hold origin: demo-board'].join(
		'\n'
	);

	it('is headed by a short question, never the whole hold reason', () => {
		const reason =
			'Fix for lost inbox notes: apply it, and report it upstream? Your notes were lost. A) Apply (recommended). B) Neither.';
		expect(holdTitle(reason, 'Inbox-note fix', 'Fix for lost inbox notes')).toBe(
			'Fix for lost inbox notes: apply it, and report it upstream?'
		);
		// A first sentence that asks nothing: the task's title when it reads as a question, without the file it names.
		expect(
			holdTitle(
				'(1) build order: Phase 1 now (rec) / both together; (2) dismiss: close (rec) / release',
				'Inbox-note fix: apply patch locally? file upstream issue? data/fm-inbox-branch-bug/report.md',
				''
			)
		).toBe('Inbox-note fix: apply patch locally? file upstream issue?');
		// Else the words before the calls, then the title, then the reason's first sentence, cut short.
		expect(
			holdTitle(
				'Captain parked it: pick any follow-ups - (a) x; (b) y.',
				'Scout: follow-ups',
				'Pick any follow-ups -'
			)
		).toBe('Pick any follow-ups');
		expect(holdTitle('Ship it. More words.', 'demo: Billing provider', null)).toBe(
			'demo: Billing provider'
		);
		expect(holdTitle(`${'Long words '.repeat(30)}end.`, null, null)).toMatch(/…$/);
	});

	it('keeps Firstmate’s stamps out of its words, and reads the task it came from', () => {
		expect(holdBody(STAMPS)).toEqual({ text: null, origin: 'demo-board' });
		expect(holdBody(`Two providers fit.\n${STAMPS}`)).toEqual({
			text: 'Two providers fit.',
			origin: 'demo-board'
		});
		expect(holdBody('No stamps here.')).toEqual({ text: 'No stamps here.', origin: null });
		// Only the stamp names the origin: the hold's own words stay as written.
		expect(holdBody('Origin: demo-board')).toEqual({ text: 'Origin: demo-board', origin: null });
	});

	it('is keyed by its task id, and shows what the task it came from reported', () => {
		const f = fleet({
			holdBody: STAMPS,
			holdTitle: 'demo: Billing provider? data/demo-board/report.md'
		});
		const hold = buildInbox({ ...sources(f), findings: () => null }).find(
			(c) => c.kind === 'hold'
		)!;
		expect(hold).toMatchObject({
			id: 'demo-billing:captain-hold',
			key: 'demo-billing',
			origin: 'demo-board',
			title: 'demo: Billing provider?',
			question: 'Choose the billing provider before work starts.'
		});
		expect(hold.evidence).toMatchObject({
			text: null,
			preview: 'http://127.0.0.1:5173/board',
			previewTask: 'demo-board',
			board: 'http://127.0.0.1:4387/session/ab12',
			report: { path: 'data/demo-board/report.md', url: null }
		});
		expect(answerText(hold, 'approve', null)).toContain('Decision key: demo-billing');
	});

	it('reads the whole body Firstmate wrote, stamps and all, as its snapshot carries it', () => {
		const table = [
			'| # | Question | Options | Recommendation |',
			'|---|---|---|---|',
			'| **D1** | Where do the rules live? | (a) Per workspace. (b) Per org. | **(a).** Simplest. |'
		];
		const lines = [
			'Captain hold set: 2026-11-14T22:56:23Z',
			'Captain hold origin: demo-board',
			'',
			`The board design is ready and needs ${'several '.repeat(30)}calls from you.`,
			...table
		];
		const hold = buildInbox({
			...sources(fleet({ holdLines: lines })),
			findings: () => null
		}).find((c) => c.kind === 'hold')!;
		expect(hold.origin).toBe('demo-board');
		// The words past the 240-character excerpt, line by line.
		expect(hold.evidence.text).toBe(
			[
				`The board design is ready and needs ${'several '.repeat(30)}calls from you.`,
				...table
			].join('\n')
		);
		expect(hold.evidence).toMatchObject({
			preview: 'http://127.0.0.1:5173/board',
			previewTask: 'demo-board'
		});
	});

	it('reads the stamps from an excerpt alone, as an older snapshot gives it', () => {
		const { body_excerpt } = snapshotBody([
			'Captain hold set: 2026-11-14T22:56:23Z',
			'Captain hold origin: demo-board',
			'Two providers fit.'
		]);
		expect(holdBody(body_excerpt)).toEqual({ text: 'Two providers fit.', origin: 'demo-board' });
		expect(holdBody('Captain hold set: 2026-11-14T22:56:23Z Two providers fit.')).toEqual({
			text: 'Two providers fit.',
			origin: null
		});
	});

	it('stays answered when Firstmate rewords it, and reads answers sent under the old key', () => {
		const first = buildInbox({ ...sources(fleet()), findings: () => null }).find(
			(c) => c.kind === 'hold'
		)!;
		const sent = (text: string): BridgeMessage => ({
			requestId: 'inbox-h1',
			text,
			taskId: 'demo-billing',
			submittedAt: new Date((T0 - 300) * 1000).toISOString(),
			delivery: 'delivered',
			deliveryDetail: null,
			acknowledged: true,
			noteId: 'n1',
			reply: null
		});
		const reworded = fleet({ holdReason: 'Which billing provider: Stripe or Paddle?' });
		const answer = sent(answerText(first, 'approve', null));
		const now = buildInbox({ ...sources(reworded, [answer]), findings: () => null });
		expect(now.find((c) => c.kind === 'hold')!.sent).toMatchObject({ choice: 'approve' });
		const legacy = (q: string) =>
			sent(
				[
					'Decision inbox answer (captain hold).',
					'Task: demo-billing (demo: Billing provider)',
					'Decision key: captain-hold',
					`Question: ${q}`,
					'Answer: Approve - Go ahead.'
				].join('\n')
			);
		const same = buildInbox({
			...sources(fleet(), [legacy('Choose the billing provider before work starts.')]),
			findings: () => null
		});
		expect(same.find((c) => c.kind === 'hold')!.sent).toMatchObject({ choice: 'approve' });
		const other = buildInbox({
			...sources(fleet(), [legacy('Another call?')]),
			findings: () => null
		});
		expect(other.find((c) => c.kind === 'hold')!.sent).toBeNull();
	});
});

describe('InboxService documents and following up', () => {
	async function service(f = fleet(), following = true) {
		const store = await MessageStore.open(path.join(stateDir, 'messages.json'), fm.root);
		const adapter = createScriptAdapter({ firstmateDir: fm.root, homeDir: fm.root });
		const messenger = new Messenger({ adapter, store });
		const log = following
			? await FollowingLog.open(path.join(stateDir, 'following.json'), fm.root)
			: null;
		const inbox = new InboxService({
			sources: () => sources(f, messenger.view().messages),
			dataDir: () => path.join(fm.root, 'data'),
			messenger,
			unavailable: () => null,
			following: log
		});
		return { inbox, log };
	}
	const write = (rel: string, text: string) => {
		mkdirSync(path.dirname(path.join(fm.root, rel)), { recursive: true });
		writeFileSync(path.join(fm.root, rel), text);
	};

	it('lists the documents in the held task’s and its origin’s data folders, and reads only those', async () => {
		write('data/demo-board/report.md', '# Board report');
		write('data/demo-board/fix.patch', '--- a\n+++ b\n+added');
		write('data/demo-board/notes.txt', 'not a document');
		write('data/demo-billing/issue-draft.md', '# Draft');
		write('data/elsewhere/secret.md', '# Not this card’s');
		const { inbox } = await service(
			fleet({
				holdBody: 'Captain hold origin: demo-board',
				holdTitle: 'Billing data/demo-board/report.md'
			})
		);
		const hold = (await inbox.view()).cards.find((c) => c.kind === 'hold')!;
		expect(hold.evidence.docs.map((d) => [d.path, d.kind])).toEqual([
			['data/demo-board/report.md', 'report'],
			['data/demo-billing/issue-draft.md', 'doc'],
			['data/demo-board/fix.patch', 'patch']
		]);
		expect(hold.evidence.docs[2].url).toBe(
			'/api/inbox/report?card=demo-billing%3Acaptain-hold&path=data%2Fdemo-board%2Ffix.patch'
		);
		expect(await inbox.reportFile(hold.id, 'data/demo-board/fix.patch')).toBe(
			path.join(fm.root, 'data/demo-board/fix.patch')
		);
		expect(await inbox.reportFile(hold.id)).toBe(path.join(fm.root, 'data/demo-board/report.md'));
		for (const p of ['data/elsewhere/secret.md', 'data/demo-board/notes.txt', '../outside.md']) {
			expect(await inbox.reportFile(hold.id, p)).toBeNull();
		}
	});

	it('keeps a decision followed up for every browser, out of the count, until it is answered', async () => {
		const { inbox, log } = await service();
		const before = (await inbox.view()).cards;
		const waiting = openCount(before, {}, Date.now());
		expect(await inbox.follow({ taskId: 'demo-billing', following: true })).toMatchObject({
			ok: true
		});
		const after = (await inbox.view()).cards;
		expect(after.find((c) => c.kind === 'hold')!.following).toEqual(expect.any(String));
		expect(openCount(after, {}, Date.now())).toBe(waiting - 1);
		// Kept in Wheelhouse's own state directory: a new reader sees it.
		const again = await FollowingLog.open(log!.file, fm.root);
		expect(again.get('demo-billing')).not.toBeNull();
		await inbox.answer('inbox-f1', { cardId: 'demo-billing:captain-hold', choice: 'approve' });
		expect(log!.get('demo-billing')).toBeNull();
	});

	it('does not carry a follow-up over to a question asked after it started', async () => {
		const { inbox } = await service();
		await inbox.follow({ taskId: 'demo-billing', following: true });
		const later = new Date(Date.now() + 60_000).toISOString();
		const { inbox: reheld } = await service(fleet({ holdSet: later }));
		expect((await reheld.view()).cards.find((c) => c.kind === 'hold')!.following).toBeNull();
	});

	it('puts a decision back to waiting, and refuses one that is not open or not named', async () => {
		const { inbox } = await service();
		await inbox.follow({ taskId: 'demo-billing', following: true });
		expect(await inbox.follow({ taskId: 'demo-billing', following: false })).toEqual({
			ok: true,
			following: null
		});
		expect((await inbox.view()).cards.find((c) => c.kind === 'hold')!.following).toBeNull();
		expect(await inbox.follow({ taskId: 'no-such-task', following: true })).toMatchObject({
			ok: false,
			status: 404
		});
		expect(await inbox.follow({ taskId: '../x', following: true })).toMatchObject({
			ok: false,
			status: 400
		});
		expect(await inbox.follow({ taskId: 'demo-billing' })).toMatchObject({
			ok: false,
			status: 400
		});
		const { inbox: none } = await service(fleet(), false);
		expect(await none.follow({ taskId: 'demo-billing', following: true })).toMatchObject({
			ok: false,
			status: 503
		});
	});
});
