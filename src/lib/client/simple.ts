import { expandAttachment, type Attachment } from '$lib/chat/attachments';
import { sendToInbox } from '$lib/client/chat.svelte';
import { SESSION_HEADER } from '$lib/client/messages';
import { postWithPasskey } from '$lib/client/passkey.svelte';
import { tv } from '$lib/client/tv.svelte';
import { changeWords, type VaultChange, type VaultSecret, type VaultStatus } from '$lib/vault';

/**
 * The simple phone view's own writes (lib/phone.ts): it reads what the TV reads
 * (lib/client/tv.svelte.ts), but answers decisions on its own route, which takes
 * one that needs a passkey; replies go to Firstmate as the chat's do, with any
 * files attached; and the vault is read by name and changed as the Vault page
 * changes it. A change that needs the captain's passkey asks for it
 * (lib/client/passkey.svelte.ts).
 */

export type Done = { ok: true; message?: string } | { ok: false; message: string };

const requestId = () => `phone-${crypto.randomUUID()}`;

async function answer(r: Response, fallback: string): Promise<Done> {
	const b = (await r.json().catch(() => ({}))) as { message?: string };
	return r.ok ? { ok: true, message: b.message } : { ok: false, message: b.message ?? fallback };
}

/** Approve or decline a decision; `what` names it for the passkey prompt. */
export async function decide(
	token: string,
	cardId: string,
	action: 'approve' | 'decline',
	extra: { pick?: string; note?: string },
	what: string
): Promise<Done> {
	try {
		const r = await postWithPasskey(
			'/api/phone/decide',
			{
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'idempotency-key': requestId(),
					[SESSION_HEADER]: token
				},
				body: JSON.stringify({ cardId, action, ...extra })
			},
			what
		);
		const done = await answer(r, 'That didn’t go through.');
		if (done.ok) void tv.load();
		return done;
	} catch {
		return { ok: false, message: 'Wheelhouse can’t be reached.' };
	}
}

/** A reply to Firstmate, about a task or not, with the files already uploaded. */
export async function reply(
	token: string,
	text: string,
	taskId: string | null,
	files: Attachment[]
): Promise<Done> {
	const body = [text.trim(), ...files.map(expandAttachment)].filter(Boolean).join('\n');
	const r = await sendToInbox(body, token, taskId);
	return r.ok ? { ok: true } : { ok: false, message: r.error };
}

export interface VaultList {
	status: VaultStatus;
	secrets: VaultSecret[];
	projects: string[];
	problem: string | null;
}

export async function vaultList(): Promise<VaultList | { message: string }> {
	try {
		const r = await fetch('/api/vault/secrets', { credentials: 'same-origin' });
		const b = (await r.json().catch(() => ({}))) as VaultList & { message?: string };
		return r.ok ? b : { message: b.message ?? 'The vault can’t be read now.' };
	} catch {
		return { message: 'Wheelhouse can’t be reached.' };
	}
}

/** One change to the vault, as the Vault page makes it; the value goes in this request only. */
export async function vaultChange(
	token: string,
	change: VaultChange
): Promise<Done & { secrets?: VaultSecret[] }> {
	try {
		const r = await postWithPasskey(
			'/api/vault',
			{
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: token },
				body: JSON.stringify(change)
			},
			changeWords(change)
		);
		const b = (await r.json().catch(() => ({}))) as { message?: string; secrets?: VaultSecret[] };
		return r.ok
			? { ok: true, message: b.message, secrets: b.secrets }
			: { ok: false, message: b.message ?? `Wheelhouse couldn’t do that (${r.status}).` };
	} catch {
		return { ok: false, message: 'Wheelhouse can’t be reached.' };
	}
}
