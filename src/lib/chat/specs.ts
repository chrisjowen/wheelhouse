/**
 * New task conversations ("spec conversations"): a thread of the chat that
 * starts with no task, where the captain talks an idea through with Firstmate,
 * for as long as it takes, until it is ready to become a task. Each has an id
 * such as `spec-7f3a9c`, an ordinary topic slug, so the chat's threads file
 * it with no change (lib/chat/topics.ts): the captain's messages go as
 * `[project spec-7f3a9c] …` and Firstmate answers under
 * `<!-- project: spec-7f3a9c -->`. Wheelhouse keeps a small record of each
 * (its title, project and where it stands; lib/server/firstmate/specs.ts).
 *
 * Firstmate keeps the conversation's draft spec current by ending a reply
 * with a fenced `spec-draft` block naming the conversation, before any
 * decision form:
 *
 *     ```spec-draft spec-7f3a9c
 *     # Offline mode for the Logbook
 *     ## Captain's intent
 *     Read the Logbook on the train with no signal.
 *     ## In scope
 *     - The last 24 hours of entries
 *     ## Done when
 *     - Entries open offline on a phone
 *     ## Decisions
 *     - Offline editing: read-only
 *     ## Open questions
 *     - Should photos be kept offline too?
 *     ```
 *
 * The chat shows the reply without the block and the draft beside the chat.
 * The captain's Create task sends one message in the thread (`createMessage`)
 * and Firstmate creates the task as it always does, then answers with a
 * machine line linking the two:
 *
 *     <!-- spec-task: spec-7f3a9c -> offline-logbook -->
 *
 * Pure, so it is unit-tested.
 */
import { parseAttachments, expandAttachment, type Attachment } from './attachments';
import type { Item } from './fold';
import { parseReply } from './reply';
import { parseMarkers, parseThread, splitThread } from './topics';

/** What a conversation's id starts with. */
export const SPEC_PREFIX = 'spec-';
const ID = /^spec-[a-z0-9]{4,24}$/;

/** Whether a thread is a New task conversation. */
export const isSpecTopic = (topic: string | null | undefined): topic is string =>
	!!topic && ID.test(topic);

/** A new conversation's id. */
export function newSpecId(random: () => number = Math.random): string {
	let s = '';
	for (let i = 0; i < 6; i++) s += Math.floor(random() * 16).toString(16);
	return `${SPEC_PREFIX}${s}`;
}

/** How the task starts, as the captain picks it at Create. */
export type SpecStart = 'prototype' | 'build' | 'scout';
export const START_WORDS: Record<SpecStart, { label: string; detail: string; sent: string }> = {
	prototype: {
		label: 'Prototype first',
		detail: 'a throwaway prototype to look at before building',
		sent: 'prototype first'
	},
	build: { label: 'Build it', detail: 'straight to the real thing', sent: 'build it' },
	scout: {
		label: 'Scout first',
		detail: 'a read of the code and a recommendation',
		sent: 'scout first'
	}
};

/** One New task conversation, as Wheelhouse keeps it. */
export interface SpecConversation {
	id: string;
	/** The captain's own title; '' until one is given (the draft's then shows). */
	title: string;
	/** The project it is for, or null until picked (required by Create). */
	project: string | null;
	createdAt: string;
	/** removed: hidden from the rail, the chat and its search; undone by setting it open again. */
	status: 'open' | 'removed';
	removedAt: string | null;
	/** When the captain pressed Create task, until Firstmate links the task. */
	askedAt: string | null;
	/** What happens to the conversation once the task is linked. */
	after: 'remove' | 'keep' | null;
	/** The task Firstmate created from it. */
	taskId: string | null;
	/** The latest draft spec Firstmate wrote (the block's body), kept across Firstmate's restarts. */
	draft: string | null;
	draftAt: string | null;
}

/** A New task conversation's row. */
export interface SpecRow {
	id: string;
	title: string;
	project: string | null;
	createdAt: string;
	/** Parts of the draft filled, of five; open questions; every part filled and none open. */
	filled: number;
	open: number;
	ready: boolean;
	/** asked: Create task sent, waiting on Firstmate; linked: the task exists. */
	state: 'asked' | 'linked' | null;
}

/** The longest title, and the longest draft kept. */
export const TITLE_MAX = 120;
export const DRAFT_MAX = 20_000;

/** The parts of a draft spec, by their heading. */
export type DraftKey = 'intent' | 'in' | 'out' | 'done' | 'decisions' | 'open' | 'notes';
const HEADINGS: Record<string, DraftKey> = {
	"captain's intent": 'intent',
	'captain’s intent': 'intent',
	intent: 'intent',
	'in scope': 'in',
	scope: 'in',
	'out of scope': 'out',
	'done when': 'done',
	decisions: 'decisions',
	'open questions': 'open',
	notes: 'notes'
};

export interface DraftSection {
	/** A known part, or null for a heading of Firstmate's own. */
	key: DraftKey | null;
	heading: string;
	/** Its Markdown, trimmed. */
	body: string;
}

export interface SpecDraft {
	title: string | null;
	sections: DraftSection[];
}

/** A draft block's body as its title and sections; null when it holds nothing. */
export function parseDraft(body: string): SpecDraft | null {
	let title: string | null = null;
	const sections: DraftSection[] = [];
	let cur: DraftSection | null = null;
	const lines: string[] = [];
	const flush = () => {
		if (cur) sections.push({ ...cur, body: lines.join('\n').trim() });
		lines.length = 0;
	};
	for (const line of body.split(/\r?\n/)) {
		const h1 = /^#\s+(.+?)\s*#*\s*$/.exec(line);
		const h2 = /^##\s+(.+?)\s*#*\s*$/.exec(line);
		if (h1 && !cur && title === null) title = h1[1].trim();
		else if (h2) {
			flush();
			const heading = h2[1].trim();
			cur = { key: HEADINGS[heading.toLowerCase()] ?? null, heading, body: '' };
		} else if (cur) lines.push(line);
	}
	flush();
	return title || sections.some((s) => s.body) ? { title, sections } : null;
}

/** A part's Markdown ('' when the draft has none). */
export const part = (d: SpecDraft | null, key: DraftKey) =>
	d?.sections
		.filter((s) => s.key === key)
		.map((s) => s.body)
		.filter(Boolean)
		.join('\n') ?? '';

/** The `- ` items of a part, as plain lines. */
export const items = (d: SpecDraft | null, key: DraftKey) =>
	part(d, key)
		.split('\n')
		.map((l) => l.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').trim())
		.filter(Boolean);

/** How far a draft has come: five parts (title, intent, scope, done when, decisions). */
export interface Readiness {
	filled: number;
	of: 5;
	open: number;
	/** Every part filled and no open question. */
	ready: boolean;
}

export function readiness(d: SpecDraft | null): Readiness {
	const filled = [
		!!d?.title,
		!!part(d, 'intent'),
		!!part(d, 'in'),
		!!part(d, 'done'),
		!!part(d, 'decisions')
	].filter(Boolean).length;
	const open = items(d, 'open').length;
	return { filled, of: 5, open, ready: filled === 5 && !open };
}

/** A conversation's name: the captain's title, else the draft's, else "New task". */
export const specTitle = (s: Pick<SpecConversation, 'title'> | null, d: SpecDraft | null) =>
	s?.title.trim() || d?.title?.trim() || 'New task';

const DRAFT_BLOCK =
	/^```spec-draft(?:[ \t]+(spec-[a-z0-9]+))?[ \t]*\r?\n([\s\S]*?)\r?\n?```[ \t]*$/gm;
const LINK = /^[ \t]{0,3}<!--\s*spec-task:\s*(spec-[a-z0-9]+)\s*->\s*([^\s>]+?)\s*-->[ \t]*$/gm;

/** A reply's words without its draft blocks and link lines, the drafts (with the id each names) and the links. */
export function specBlocks(text: string): {
	words: string;
	drafts: { id: string | null; body: string }[];
	links: { spec: string; task: string }[];
} {
	if (!text.includes('```spec-draft') && !text.includes('spec-task:'))
		return { words: text, drafts: [], links: [] };
	const drafts: { id: string | null; body: string }[] = [];
	const links: { spec: string; task: string }[] = [];
	const words = text
		.replace(DRAFT_BLOCK, (_, id: string | undefined, body: string) => {
			drafts.push({ id: id ?? null, body });
			return '';
		})
		.replace(LINK, (_, spec: string, task: string) => {
			links.push({ spec, task });
			return '';
		})
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	return { words, drafts, links };
}

/** What Firstmate's replies say about the conversations: each one's newest draft, and the tasks made from them. */
export interface SpecNews {
	drafts: Map<string, { body: string; at: string }>;
	links: Map<string, string>;
}

/**
 * The newest draft of each conversation and its linked task, read from the
 * chat's replies. A block names its conversation, else it belongs to the
 * conversation its section is filed under (a `spec-` marker, carried across
 * the reply's parts).
 */
export function specNews(chat: readonly Item[]): SpecNews {
	const drafts = new Map<string, { body: string; at: string }>();
	const links = new Map<string, string>();
	for (const it of chat) {
		if (it.kind !== 'turn') continue;
		let carry: string | null = null;
		for (const p of it.parts) {
			if (p.kind !== 'text') continue;
			if (!p.text.includes('spec-')) {
				for (const s of parseMarkers(p.text)) if (s.slug) carry = splitThread(s.slug).slug;
				continue;
			}
			for (const s of parseMarkers(p.text)) {
				if (s.slug) carry = splitThread(s.slug).slug;
				const found = specBlocks(s.text);
				for (const d of found.drafts) {
					const id = d.id ?? (isSpecTopic(carry) ? carry : null);
					if (id) drafts.set(id, { body: d.body, at: it.at });
				}
				for (const l of found.links) links.set(l.spec, l.task);
			}
		}
	}
	return { drafts, links };
}

/** The files the captain attached in a conversation, each once. */
export function specFiles(chat: readonly Item[], id: string): Attachment[] {
	const out = new Map<string, Attachment>();
	for (const it of chat) {
		if (it.kind !== 'user') continue;
		const sent = parseThread(parseReply(it.text).body);
		if (!sent.topic || splitThread(sent.topic).slug !== id) continue;
		for (const f of parseAttachments(sent.text).files) out.set(f.path, f);
	}
	return [...out.values()];
}

/**
 * Whether Firstmate's current session has heard this conversation yet: a
 * captain's message in it since the session began. Otherwise the draft so far
 * goes with the next message, so a conversation picks up where it left off
 * after Firstmate restarts.
 */
export function heardThisSession(chat: readonly Item[], id: string): boolean {
	for (let i = chat.length - 1; i >= 0; i--) {
		const it = chat[i];
		if (it.kind === 'session') return false;
		if (it.kind !== 'user') continue;
		const body = parseReply(it.text).body;
		const sent = parseThread(body.replace(/^\/\S+\s+/, ''));
		if (sent.topic && splitThread(sent.topic).slug === id) return true;
	}
	return false;
}

/** The draft so far, as a block that goes with a message (and that the chat does not show). */
export const carriedDraft = (id: string, draft: string) =>
	`\`\`\`spec-draft ${id}\n${draft.trim()}\n\`\`\``;

/** A draft as the brief the captain reviews at Create: the intent, then scope and done when. */
export function briefOf(d: SpecDraft | null): string {
	if (!d) return '';
	const out: string[] = [];
	const intent = part(d, 'intent');
	if (intent) out.push(intent);
	const list = (label: string, key: DraftKey) => {
		const xs = items(d, key);
		if (xs.length) out.push(`${label}:\n${xs.map((x) => `- ${x}`).join('\n')}`);
	};
	list('In scope', 'in');
	list('Out of scope', 'out');
	list('Done when', 'done');
	list('Notes', 'notes');
	return out.join('\n\n');
}

export interface CreateAsk {
	id: string;
	title: string;
	project: string;
	start: SpecStart;
	/** The captain's intent, as reviewed and edited. */
	brief: string;
	decisions: string[];
	files: Attachment[];
}

/** The one message Create task sends in the conversation's thread (with its thread tag added by the sender). */
export function createMessage(a: CreateAsk): string {
	return [
		'Create a task from this New task conversation.',
		`Project: ${a.project} · Start: ${START_WORDS[a.start].sent} · Title: ${a.title.trim()}`,
		"Captain's intent (as reviewed and edited):",
		a.brief.trim(),
		...(a.decisions.length ? [`Decisions: ${a.decisions.join('; ')}`] : []),
		`When it exists, answer with <!-- spec-task: ${a.id} -> <task-id> --> on its own line.`,
		...a.files.map(expandAttachment)
	].join('\n');
}
