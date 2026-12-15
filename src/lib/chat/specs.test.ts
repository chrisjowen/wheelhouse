import { describe, expect, it } from 'vitest';
import type { Item } from './fold';
import {
	briefOf,
	carriedDraft,
	createMessage,
	heardThisSession,
	isSpecTopic,
	newSpecId,
	parseDraft,
	readiness,
	specBlocks,
	specFiles,
	specNews,
	specTitle
} from './specs';

const DRAFT = [
	'# Offline mode for the Logbook',
	"## Captain's intent",
	'Read the Logbook on the train with no signal.',
	'## In scope',
	'- The last 24 hours of entries',
	'## Done when',
	'- Entries open offline on a phone',
	'## Decisions',
	'- Offline editing: read-only',
	'## Open questions',
	'- Photos too?'
].join('\n');

const user = (id: string, text: string, at = '2026-12-15T10:00:00Z'): Item => ({
	kind: 'user',
	id,
	text,
	at,
	queued: false,
	command: false
});
const turn = (id: string, texts: string[], at = '2026-12-15T10:01:00Z'): Item => ({
	kind: 'turn',
	id,
	parts: texts.map((text, i) => ({ kind: 'text' as const, id: `${id}-${i}`, text })),
	at,
	durationMs: null,
	done: true,
	interrupted: false,
	trigger: 'captain'
});

describe('spec ids', () => {
	it('makes ids that are spec topics', () => {
		const id = newSpecId();
		expect(id).toMatch(/^spec-[0-9a-f]{6}$/);
		expect(isSpecTopic(id)).toBe(true);
		expect(isSpecTopic('wheelhouse')).toBe(false);
		expect(isSpecTopic(null)).toBe(false);
	});
});

describe('parseDraft and readiness', () => {
	it('reads the title and parts, and counts what is filled', () => {
		const d = parseDraft(DRAFT);
		expect(d?.title).toBe('Offline mode for the Logbook');
		expect(d?.sections.map((s) => s.key)).toEqual(['intent', 'in', 'done', 'decisions', 'open']);
		expect(readiness(d)).toEqual({ filled: 5, of: 5, open: 1, ready: false });
		expect(
			readiness(parseDraft(DRAFT.replace(/## Open questions\n- Photos too\?/, '')))
		).toMatchObject({
			ready: true
		});
	});

	it('keeps a heading of its own, and names an untitled conversation', () => {
		const d = parseDraft('## Risks\n- Storage quota');
		expect(d?.sections[0]).toEqual({ key: null, heading: 'Risks', body: '- Storage quota' });
		expect(specTitle({ title: '' }, d)).toBe('New task');
		expect(specTitle({ title: 'Mine' }, parseDraft(DRAFT))).toBe('Mine');
		expect(parseDraft('')).toBeNull();
	});

	it('turns the draft into a brief to review', () => {
		expect(briefOf(parseDraft(DRAFT))).toBe(
			'Read the Logbook on the train with no signal.\n\nIn scope:\n- The last 24 hours of entries\n\nDone when:\n- Entries open offline on a phone'
		);
	});
});

describe('specBlocks', () => {
	it('takes the draft block and the link line out of a reply', () => {
		const text = `Here is where we are.\n\n\`\`\`spec-draft spec-7f3a9c\n${DRAFT}\n\`\`\`\n<!-- spec-task: spec-7f3a9c -> offline-logbook -->`;
		const r = specBlocks(text);
		expect(r.words).toBe('Here is where we are.');
		expect(r.drafts).toEqual([{ id: 'spec-7f3a9c', body: DRAFT }]);
		expect(r.links).toEqual([{ spec: 'spec-7f3a9c', task: 'offline-logbook' }]);
	});

	it('leaves other text alone', () => {
		expect(specBlocks('```ts\nconst a = 1;\n```').words).toBe('```ts\nconst a = 1;\n```');
	});
});

describe('specNews', () => {
	it('files a block without an id under its marker, the newest winning, and reads links', () => {
		const chat = [
			turn('a', ['<!-- project: spec-abc123 -->\nFirst.\n```spec-draft\n# One\n```']),
			turn(
				'b',
				['<!-- project: spec-abc123 -->\nThen.', '```spec-draft\n# Two\n```'],
				'2026-12-15T11:00:00Z'
			),
			turn('c', [
				'<!-- project: wheelhouse/x1 -->\nMade it.\n<!-- spec-task: spec-abc123 -> x1 -->'
			])
		];
		const n = specNews(chat);
		expect(n.drafts.get('spec-abc123')).toEqual({ body: '# Two', at: '2026-12-15T11:00:00Z' });
		expect(n.links.get('spec-abc123')).toBe('x1');
	});
});

describe('the captain’s side', () => {
	it('collects the files attached in a conversation', () => {
		const chat = [
			user(
				'1',
				'[project spec-abc123] Look\n[attached file /tmp/u/shot.png — shot.png, 12 KB, image/png]'
			),
			user(
				'2',
				'[project wheelhouse] Not this\n[attached file /tmp/u/other.png — other.png, 1 KB, image/png]'
			)
		];
		expect(specFiles(chat, 'spec-abc123').map((f) => f.name)).toEqual(['shot.png']);
	});

	it('knows whether this session of Firstmate has heard the conversation, commands included', () => {
		const old = [
			user('1', '[project spec-abc123] Hi'),
			{ kind: 'session', id: 's', at: '', first: false } as Item
		];
		expect(heardThisSession(old, 'spec-abc123')).toBe(false);
		expect(
			heardThisSession(
				[...old, user('2', '/brainstorming [project spec-abc123] go')],
				'spec-abc123'
			)
		).toBe(true);
		expect(carriedDraft('spec-abc123', '# T\n')).toBe('```spec-draft spec-abc123\n# T\n```');
	});

	it('writes the Create task message with what goes with it', () => {
		const text = createMessage({
			id: 'spec-abc123',
			title: 'Offline Logbook',
			project: 'wheelhouse',
			start: 'prototype',
			brief: 'Read it offline.',
			decisions: ['Offline editing: read-only'],
			files: [{ path: '/tmp/u/shot.png', name: 'shot.png', size: 2048, type: 'image/png' }]
		});
		expect(text).toContain('Project: wheelhouse · Start: prototype first · Title: Offline Logbook');
		expect(text).toContain("Captain's intent (as reviewed and edited):\nRead it offline.");
		expect(text).toContain('Decisions: Offline editing: read-only');
		expect(text).toContain('<!-- spec-task: spec-abc123 -> <task-id> -->');
		expect(text).toContain('[attached file /tmp/u/shot.png — shot.png, 2 KB, image/png]');
	});
});
