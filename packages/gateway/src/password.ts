// Signing in with an email address and a password (design.md, "Email and password"): how a password
// is checked before it is kept, and how it is kept. Only a salted scrypt hash is stored, never the password.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt) as (password: string, salt: Buffer, keylen: number, options: crypto.ScryptOptions) => Promise<Buffer>;

/** scrypt's cost: 2^15 rounds of 8-block mixing, about 32 MiB and a few tens of milliseconds a guess. */
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_BYTES = 32;

export const PASSWORD_MIN = 12;
/** Long enough for any passphrase; the cap keeps one guess from hashing megabytes. */
export const PASSWORD_MAX = 256;

/** An address mail can be sent to: something@domain.tld, no spaces, commas or angle brackets; lower-cased. */
export function normalEmail(value: unknown): string | undefined {
	const email = String(value ?? '').trim().toLowerCase();
	return email.length <= 254 && /^[^\s@<>()",;:]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/.test(email) ? email : undefined;
}

/** Why `password` can't be kept for `email`, or undefined when it can. */
export function passwordProblem(password: string, email: string): string | undefined {
	if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
	if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
	if (/^(.)\1*$/.test(password)) return 'Use more than one character over and over.';
	const lower = password.toLowerCase();
	if (lower === email || lower === email.slice(0, email.indexOf('@'))) return "Don't use your email address as your password.";
	return undefined;
}

/** The kept form of a password: `scrypt$N$r$p$salt$hash`, salt and hash base64url. */
export async function hashPassword(password: string): Promise<string> {
	const salt = crypto.randomBytes(16);
	const key = await scrypt(password.normalize('NFKC'), salt, KEY_BYTES, COST);
	return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/** A hash no password matches, checked against when there is no account, so a wrong email takes as long as a wrong password. */
const DUMMY = `scrypt$${COST.N}$${COST.r}$${COST.p}$${crypto.randomBytes(16).toString('base64url')}$${crypto.randomBytes(KEY_BYTES).toString('base64url')}`;

/**
 * What an email identity keeps when it has no password: one made by signing in with a mailed link
 * (control/email-link-routes.ts). No password matches it; choosing a new password replaces it.
 */
export const NO_PASSWORD = 'none';

/** Whether `password` is the one `kept` was made from; with no `kept`, or NO_PASSWORD, false after the same work. */
export async function checkPassword(password: string, kept: string | undefined): Promise<boolean> {
	if (kept === NO_PASSWORD) kept = undefined;
	const parts = (kept ?? DUMMY).split('$');
	if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
	const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
	const expected = Buffer.from(parts[5]!, 'base64url');
	if (!Number.isInteger(N) || N < 2 || N > 2 ** 20 || r < 1 || r > 32 || p < 1 || p > 16 || expected.length !== KEY_BYTES) return false;
	const key = await scrypt(password.normalize('NFKC'), Buffer.from(parts[4]!, 'base64url'), KEY_BYTES, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 });
	return crypto.timingSafeEqual(key, expected) && kept !== undefined;
}
