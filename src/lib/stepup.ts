/**
 * Approving a sensitive change with the captain's passkey (lib/server/stepup.ts),
 * as the page and the server both name it. Through Wheelhouse Cloud, on a
 * machine with pinned passkeys, a change to the vault or an answer to a
 * decision that needs a passkey is first refused with `403 needs_passkey` and a
 * challenge bound to that one change; the page signs it with one of the pinned
 * passkeys and sends the same change again with the signature in
 * PASSKEY_HEADER. On this computer itself, or a machine paired without pins,
 * nothing is asked: there is no passkey to ask for.
 */

/** The header a change carries its passkey signature in, as JSON (`PasskeyProof`). */
export const PASSKEY_HEADER = 'x-wheelhouse-passkey';

/** The error a change is refused with until a passkey signs it. */
export const NEEDS_PASSKEY = 'needs_passkey';

/** What a refusal asks the page to sign: WebAuthn's `get` options, b64u. */
export interface PasskeyAsk {
	error: typeof NEEDS_PASSKEY;
	message: string;
	challenge: string;
	/** The credential ids of the passkeys this machine pins. */
	credentials: string[];
	rpId: string;
}

/** A WebAuthn assertion, its buffers b64u. */
export interface PasskeyAssertion {
	id: string;
	type: 'public-key';
	response: { clientDataJSON: string; authenticatorData: string; signature: string };
}

/** What the page sends back in PASSKEY_HEADER. */
export interface PasskeyProof {
	challenge: string;
	assertion: PasskeyAssertion;
}

/** Whether a refusal's body asks for a passkey. */
export const isPasskeyAsk = (b: unknown): b is PasskeyAsk =>
	!!b &&
	typeof b === 'object' &&
	(b as PasskeyAsk).error === NEEDS_PASSKEY &&
	typeof (b as PasskeyAsk).challenge === 'string' &&
	typeof (b as PasskeyAsk).rpId === 'string' &&
	Array.isArray((b as PasskeyAsk).credentials);
