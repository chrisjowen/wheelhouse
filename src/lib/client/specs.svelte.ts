import { parseDraft, type SpecConversation, type SpecDraft } from '$lib/chat/specs';
import { SESSION_HEADER } from './messages';

const ENDPOINT = '/api/specs';

export type SpecChange = Partial<
	Pick<
		SpecConversation,
		'title' | 'project' | 'status' | 'askedAt' | 'after' | 'taskId' | 'draft' | 'draftAt'
	>
>;

/** A short note at the foot of the page, with Undo for a removal. */
export interface SpecToast {
	key: number;
	text: string;
	/** The conversation Undo brings back. */
	undo: string | null;
}

/**
 * The New task conversations (lib/chat/specs.ts), kept by the Wheelhouse
 * server (`/api/specs`) so every device shows the same ones. Changes show at
 * once and are undone when the server refuses them.
 */
class Specs {
	all = $state<SpecConversation[]>([]);
	available = $state(true);
	loaded = $state(false);
	toast = $state<SpecToast | null>(null);
	private seq = 0;
	private toastTimer: ReturnType<typeof setTimeout> | null = null;

	/** The open ones, newest first. */
	get open(): SpecConversation[] {
		return this.all.filter((s) => s.status === 'open').reverse();
	}

	get(id: string | null | undefined): SpecConversation | null {
		return id ? (this.all.find((s) => s.id === id) ?? null) : null;
	}

	/** A conversation's kept draft, parsed. */
	draft(id: string | null | undefined): SpecDraft | null {
		const d = this.get(id)?.draft;
		return d ? parseDraft(d) : null;
	}

	async refresh() {
		const n = ++this.seq;
		try {
			const res = await fetch(ENDPOINT);
			if (!res.ok) return;
			const body = (await res.json()) as { available?: boolean; specs?: SpecConversation[] };
			if (n !== this.seq) return;
			this.available = body.available !== false;
			if (Array.isArray(body.specs)) this.all = body.specs;
			this.loaded = true;
		} catch {
			// the server could not be reached; what is shown stays
		}
	}

	/** Starts a conversation; its id, or null when it could not be kept. */
	async create(token: string, init: { project?: string | null } = {}): Promise<string | null> {
		try {
			const res = await fetch(ENDPOINT, {
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: token },
				body: JSON.stringify(init)
			});
			if (!res.ok) return null;
			const { spec } = (await res.json()) as { spec: SpecConversation };
			this.seq++;
			this.all = [...this.all.filter((s) => s.id !== spec.id), spec];
			return spec.id;
		} catch {
			return null;
		}
	}

	/** Changes a conversation at once and has the server keep it; a refused change is undone. */
	async update(id: string, change: SpecChange, token: string): Promise<boolean> {
		const was = this.get(id);
		if (!was) return false;
		this.seq++;
		this.put({ ...was, ...change });
		try {
			const res = await fetch(`${ENDPOINT}/${encodeURIComponent(id)}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: token },
				body: JSON.stringify(change)
			});
			if (res.ok) {
				const { spec } = (await res.json()) as { spec: SpecConversation };
				this.put(spec);
				return true;
			}
		} catch {
			// the server could not be reached
		}
		this.put(was);
		return false;
	}

	/** Removes a conversation from the rail, the chat and its search, with Undo for a while. */
	async remove(id: string, token: string, text?: string) {
		const ok = await this.update(id, { status: 'removed' }, token);
		if (ok) this.say(text ?? 'Conversation removed.', id);
		return ok;
	}

	async undo(token: string) {
		const id = this.toast?.undo;
		this.toast = null;
		if (id) await this.update(id, { status: 'open' }, token);
	}

	say(text: string, undo: string | null = null) {
		this.toast = { key: Date.now(), text, undo };
		if (this.toastTimer) clearTimeout(this.toastTimer);
		this.toastTimer = setTimeout(() => (this.toast = null), 20_000);
	}

	private put(spec: SpecConversation) {
		this.all = this.all.map((s) => (s.id === spec.id ? spec : s));
	}
}

export const specs = new Specs();
