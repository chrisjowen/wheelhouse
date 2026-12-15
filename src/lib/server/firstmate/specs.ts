import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
	DRAFT_MAX,
	isSpecTopic,
	newSpecId,
	TITLE_MAX,
	type SpecConversation
} from '../../chat/specs';
import { storeFileFor } from '../store/store';

/**
 * The New task conversations (lib/chat/specs.ts): each one's title, project
 * and where it stands, so a conversation shows on the rail before it has a
 * message, and stays linked to the task made from it. It lives beside the
 * message store, in Wheelhouse's own state directory. Removing one only marks
 * it removed (undone by opening it again); the oldest removed ones are
 * forgotten past MAX_SPECS. A missing or unreadable file means there are none,
 * and a failed write keeps the change in memory.
 */

export const SPECS_SCHEMA = 'wheelhouse-spec-conversations.v1';
export const MAX_SPECS = 200;
const PROJECT = /^[A-Za-z0-9][\w.-]{0,79}$/;
const TASK = /^[\w.@-]{1,120}$/;

export function specsFileFor(stateDir: string, homeDir: string): string {
	return path.join(path.dirname(storeFileFor(stateDir, homeDir)), 'spec-conversations.json');
}

/** What the captain can change about a conversation. */
export interface SpecPatch {
	title?: string;
	project?: string | null;
	status?: 'open' | 'removed';
	askedAt?: string | null;
	after?: 'remove' | 'keep' | null;
	taskId?: string | null;
	draft?: string | null;
	draftAt?: string | null;
}

const isTime = (v: unknown): v is string =>
	typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

/** A request's body as a patch, or a reason it is not one. */
export function readPatch(body: Record<string, unknown>): SpecPatch | string {
	const out: SpecPatch = {};
	if ('title' in body) {
		if (typeof body.title !== 'string' || body.title.length > TITLE_MAX)
			return `A title is up to ${TITLE_MAX} characters.`;
		out.title = body.title.trim();
	}
	if ('project' in body) {
		if (body.project !== null && (typeof body.project !== 'string' || !PROJECT.test(body.project)))
			return 'Name a project by its id.';
		out.project = body.project as string | null;
	}
	if ('status' in body) {
		if (body.status !== 'open' && body.status !== 'removed') return 'A status is open or removed.';
		out.status = body.status;
	}
	if ('askedAt' in body) {
		if (body.askedAt !== null && !isTime(body.askedAt)) return 'askedAt is a time.';
		out.askedAt = body.askedAt as string | null;
	}
	if ('after' in body) {
		if (body.after !== null && body.after !== 'remove' && body.after !== 'keep')
			return 'after is remove or keep.';
		out.after = body.after as SpecPatch['after'];
	}
	if ('taskId' in body) {
		if (body.taskId !== null && (typeof body.taskId !== 'string' || !TASK.test(body.taskId)))
			return 'Name the task by its id.';
		out.taskId = body.taskId as string | null;
	}
	if ('draft' in body) {
		if (body.draft !== null && (typeof body.draft !== 'string' || body.draft.length > DRAFT_MAX))
			return `A draft is up to ${DRAFT_MAX} characters.`;
		out.draft = body.draft as string | null;
	}
	if ('draftAt' in body) {
		if (body.draftAt !== null && !isTime(body.draftAt)) return 'draftAt is a time.';
		out.draftAt = body.draftAt as string | null;
	}
	return out;
}

/** A conversation read back from the file, or null when it is not one. */
function readSpec(v: unknown): SpecConversation | null {
	if (!v || typeof v !== 'object') return null;
	const o = v as Record<string, unknown>;
	if (typeof o.id !== 'string' || !isSpecTopic(o.id) || !isTime(o.createdAt)) return null;
	const p = readPatch(o);
	if (typeof p === 'string') return null;
	return {
		id: o.id,
		title: p.title ?? '',
		project: p.project ?? null,
		createdAt: o.createdAt,
		status: p.status ?? 'open',
		removedAt: isTime(o.removedAt) ? o.removedAt : null,
		askedAt: p.askedAt ?? null,
		after: p.after ?? null,
		taskId: p.taskId ?? null,
		draft: p.draft ?? null,
		draftAt: p.draftAt ?? null
	};
}

export class SpecStore {
	private specs: SpecConversation[] = [];
	private writing: Promise<void> = Promise.resolve();

	private constructor(
		readonly file: string,
		private home: string
	) {}

	static async open(file: string, home: string): Promise<SpecStore> {
		const store = new SpecStore(file, home);
		try {
			const doc = JSON.parse(await readFile(file, 'utf8'));
			if (doc?.schema === SPECS_SCHEMA && Array.isArray(doc.specs))
				store.specs = (doc.specs as unknown[]).map(readSpec).filter((s) => s !== null);
		} catch {
			// none yet
		}
		return store;
	}

	/** Every conversation, removed ones included, oldest first. */
	list(): readonly SpecConversation[] {
		return this.specs;
	}

	get(id: string): SpecConversation | null {
		return this.specs.find((s) => s.id === id) ?? null;
	}

	/** The removed conversations' ids, which the chat's search leaves out. */
	removed(): string[] {
		return this.specs.filter((s) => s.status === 'removed').map((s) => s.id);
	}

	/** Starts a conversation, with a title and project when the captain gave them. */
	async create(
		init: { title?: string; project?: string | null } = {},
		now = new Date()
	): Promise<SpecConversation> {
		let id = newSpecId();
		while (this.get(id)) id = newSpecId();
		const spec: SpecConversation = {
			id,
			title: init.title?.trim() ?? '',
			project: init.project ?? null,
			createdAt: now.toISOString(),
			status: 'open',
			removedAt: null,
			askedAt: null,
			after: null,
			taskId: null,
			draft: null,
			draftAt: null
		};
		this.specs = [...this.specs, spec];
		const removed = this.specs.filter((s) => s.status === 'removed');
		const over = this.specs.length - MAX_SPECS;
		if (over > 0) {
			const drop = new Set(removed.slice(0, over).map((s) => s.id));
			this.specs = this.specs.filter((s) => !drop.has(s.id));
		}
		await this.save().catch(() => {});
		return spec;
	}

	/** Changes a conversation; null when there is no such conversation. */
	async update(id: string, patch: SpecPatch, now = new Date()): Promise<SpecConversation | null> {
		const at = this.specs.findIndex((s) => s.id === id);
		if (at < 0) return null;
		const was = this.specs[at];
		const next: SpecConversation = { ...was, ...patch };
		if (patch.status === 'removed' && was.status !== 'removed') next.removedAt = now.toISOString();
		if (patch.status === 'open') next.removedAt = null;
		this.specs = this.specs.map((s, i) => (i === at ? next : s));
		await this.save().catch(() => {});
		return next;
	}

	private save(): Promise<void> {
		const write = this.writing.then(() => this.write());
		this.writing = write.catch(() => {});
		return write;
	}

	private async write(): Promise<void> {
		const text = `${JSON.stringify({ schema: SPECS_SCHEMA, home: this.home, specs: this.specs }, null, '\t')}\n`;
		await mkdir(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
		try {
			await writeFile(tmp, text, { mode: 0o600 });
			await rename(tmp, this.file);
		} catch (e) {
			await rm(tmp, { force: true });
			throw e;
		}
	}
}
