import { isPasskeyAsk, PASSKEY_HEADER, type PasskeyAsk, type PasskeyProof } from '$lib/stepup';

/**
 * Approving a sensitive change with the captain's passkey, in the browser
 * (lib/stepup.ts, lib/server/stepup.ts). A change is sent as usual; when the
 * server answers `403 needs_passkey` with a challenge for it, the captain is
 * asked (`passkeyPrompt`, which a dialog or the phone's sheet shows), and on
 * their tap the passkey signs it and the same change goes again with the
 * signature. The tap matters: a browser opens the passkey prompt only just
 * after the person did something.
 */

const toBytes = (b64u: string) => {
	const s = atob(b64u.replace(/-/g, '+').replace(/_/g, '/'));
	const out = new Uint8Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
	return out;
};

const toB64u = (buf: ArrayBuffer) => {
	let s = '';
	for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Why the passkey didn't sign, in the captain's words. */
export function passkeyProblem(e: unknown): string {
	const name = (e as { name?: string } | null)?.name;
	if (name === 'NotAllowedError') return 'The passkey was cancelled or timed out.';
	if (name === 'SecurityError') return 'This address can’t use your Wheelhouse Cloud passkey.';
	if (typeof PublicKeyCredential === 'undefined') return 'This browser can’t use a passkey.';
	return 'The passkey couldn’t sign it. Try again.';
}

/** Sign what the server asked, with one of the passkeys it named. Throws when the captain cancels or the browser can't. */
export async function signAsk(ask: PasskeyAsk): Promise<PasskeyProof> {
	const cred = (await navigator.credentials.get({
		publicKey: {
			challenge: toBytes(ask.challenge),
			rpId: ask.rpId,
			allowCredentials: ask.credentials.map((id) => ({ type: 'public-key', id: toBytes(id) })),
			userVerification: 'required',
			timeout: 120_000
		}
	})) as PublicKeyCredential | null;
	if (!cred) throw new Error('No passkey was used.');
	const r = cred.response as AuthenticatorAssertionResponse;
	return {
		challenge: ask.challenge,
		assertion: {
			id: cred.id,
			type: 'public-key',
			response: {
				clientDataJSON: toB64u(r.clientDataJSON),
				authenticatorData: toB64u(r.authenticatorData),
				signature: toB64u(r.signature)
			}
		}
	};
}

/** The one ask on screen: what the dialog or sheet shows, until the captain taps or cancels. */
class PasskeyPrompt {
	ask = $state<PasskeyAsk | null>(null);
	/** What the change is, for the prompt's title ("Approve: merge #142"). */
	what = $state('');
	private settle: ((ok: boolean) => void) | null = null;

	request(ask: PasskeyAsk, what: string): Promise<boolean> {
		this.settle?.(false);
		this.ask = ask;
		this.what = what;
		return new Promise((resolve) => (this.settle = resolve));
	}

	/** The captain tapped Use passkey (true) or cancelled (false). */
	answer(ok: boolean) {
		const settle = this.settle;
		this.settle = null;
		this.ask = null;
		settle?.(ok);
	}
}

export const passkeyPrompt = new PasskeyPrompt();

const refused = (message: string) =>
	new Response(JSON.stringify({ message }), {
		status: 403,
		headers: { 'content-type': 'application/json' }
	});

/**
 * `fetch` a change, and when the server asks for the passkey, ask the captain
 * (`what` names the change), sign and send it again. Answers the server's last
 * answer, or a 403 with why when the captain cancelled or the passkey didn't sign.
 */
export async function postWithPasskey(
	url: string,
	init: RequestInit,
	what: string
): Promise<Response> {
	const first = await fetch(url, init);
	if (first.status !== 403) return first;
	const ask: unknown = await first
		.clone()
		.json()
		.catch(() => null);
	if (!isPasskeyAsk(ask)) return first;
	if (!(await passkeyPrompt.request(ask, what)))
		return refused('Not approved: no passkey was used.');
	let proof: PasskeyProof;
	try {
		proof = await signAsk(ask);
	} catch (e) {
		return refused(passkeyProblem(e));
	}
	const headers = new Headers(init.headers);
	headers.set(PASSKEY_HEADER, JSON.stringify(proof));
	return fetch(url, { ...init, headers });
}
