// Signing in with an email address and a password (design.md, "Email and password"), at
// /auth/password: registering one, confirming the address from a mailed link, signing in, and
// setting a new password from another. It establishes who you are, as GitHub does: making the
// account (WHC_SIGNUP, an invite, a passkey) is the control plane's, as for every way of signing in.
import type { ServerResponse } from 'node:http';
import type { Mailer } from '../mail.js';
import { checkPassword, hashPassword, normalEmail, passwordProblem, PASSWORD_MIN } from '../password.js';
import { safeNext } from '../relay/relay.js';
import { DAY, HOUR, MIN, type PasswordIdentity, type Store, type User } from '../store.js';
import { AccessLimiter } from './access.js';
import { html, type Html } from './html.js';

export interface PasswordCtx {
	url: URL;
	ip: string;
	res: ServerResponse;
	auth?: { user: User };
}

/** What the routes need from the control plane. */
export interface PasswordKit<C> {
	page(c: C, title: string, body: Html, opts?: { status?: number; narrow?: boolean }): void;
	redirect(c: C, location: string): void;
	message(c: C, status: number, title: string, text: string | Html): void;
	/** Signs `user` in (no passkey: what needs one still asks) and goes to `next`; `via` says how, for the audit log. */
	signIn(c: C, user: User, next: string, via: 'password' | 'email-link'): Promise<void>;
	/** Holds the confirmed identity for this browser while its owner makes an account or links one, and goes there. */
	hold(c: C, identity: PasswordIdentity, next: string): Promise<void>;
	/** Signs the user out everywhere: their password was just reset. */
	endSessions(userId: string, ip: string): Promise<void>;
	/** Signs this browser's session out (c.auth goes), for someone switching to another account. */
	signOut(c: C): Promise<void>;
	/** A fresh passkey, or the form's own; otherwise renders a page that asks for it and re-posts `body` (Control.stepup). */
	stepup(c: C, body: Record<string, unknown>, what: string): Promise<boolean>;
	/** Adds a confirmed email to the signed-in user's account; false when another account has it first. */
	addEmail(c: C, identity: PasswordIdentity): Promise<boolean>;
	/** Passkeys are optional on this gateway (WHC_PASSKEYS=optional): an account needn't make one. */
	passkeysOptional: boolean;
}

/** How long a link to confirm an address, and one to set a new password, works. */
export const VERIFY_TTL = DAY;
export const RESET_TTL = HOUR;
/** How long the choice an email sign-in asks someone signed in as another account (choicePage) stays open. */
export const CHOICE_TTL = 15 * MIN;

/**
 * Guesses: a few dozen tries from one address in a quarter of an hour, and ten wrong passwords for
 * one email (then that email waits, whoever is guessing). Mail: a few links an hour to one address,
 * from one address, and a daily ceiling for everyone.
 */
export const PASSWORD_LIMITS = {
	tries: { perIp: 30, windowMs: 15 * MIN, ceiling: Number.MAX_SAFE_INTEGER, ceilingMs: 15 * MIN, what: 'password sign-in tries' },
	wrong: { perIp: 10, windowMs: 15 * MIN, ceiling: Number.MAX_SAFE_INTEGER, ceilingMs: 15 * MIN, what: 'wrong passwords' },
	mailFrom: { perIp: 10, windowMs: HOUR, ceiling: 2000, ceilingMs: DAY, what: 'sign-in emails' },
	mailTo: { perIp: 3, windowMs: HOUR, ceiling: Number.MAX_SAFE_INTEGER, ceilingMs: HOUR, what: 'sign-in emails to one address' }
};

const minutes = (s: number) => `${Math.ceil(s / 60)} minute${s > 60 ? 's' : ''}`;

export class PasswordRoutes<C extends PasswordCtx> {
	readonly tries: AccessLimiter;
	readonly wrong: AccessLimiter;
	readonly mailFrom: AccessLimiter;
	readonly mailTo: AccessLimiter;

	constructor(
		private store: Store,
		private mailer: Mailer,
		private kit: PasswordKit<C>,
		/** The gateway's origin, for the links it mails, and its name, for their subject. */
		private origin: string,
		private brandName: string,
		now: () => number = Date.now
	) {
		this.tries = new AccessLimiter(PASSWORD_LIMITS.tries, now);
		this.wrong = new AccessLimiter(PASSWORD_LIMITS.wrong, now);
		this.mailFrom = new AccessLimiter(PASSWORD_LIMITS.mailFrom, now);
		this.mailTo = new AccessLimiter(PASSWORD_LIMITS.mailTo, now);
	}

	sweep() {
		for (const l of [this.tries, this.wrong, this.mailFrom, this.mailTo]) l.sweep();
	}

	/** Handles /auth/password and what is under it; false for any other path. */
	async handle(c: C, method: string, p: string, body: Record<string, unknown>): Promise<boolean> {
		const next = safeNext(String((method === 'POST' ? body.next : c.url.searchParams.get('next')) ?? '/'));
		const token = String((method === 'POST' ? body.token : c.url.searchParams.get('token')) ?? '');
		if (p === '/auth/password' && method === 'GET') return this.done(this.signInPage(c, next, { email: c.url.searchParams.get('email') ?? '', notice: c.url.searchParams.has('reset') ? 'Your password is changed. Sign in with it.' : undefined }));
		if (p === '/auth/password' && method === 'POST') return this.done(await this.signIn(c, body, next));
		if (p === '/auth/password/new' && method === 'GET') return this.done(this.registerPage(c, next, {}));
		if (p === '/auth/password/new' && method === 'POST') return this.done(await this.register(c, body, next));
		if (p === '/auth/password/confirm' && method === 'GET') return this.done(await this.confirmPage(c, token));
		if (p === '/auth/password/confirm' && method === 'POST') return this.done(await this.confirm(c, token, body));
		if (p === '/auth/password/forgot' && method === 'GET') return this.done(this.forgotPage(c, { email: c.url.searchParams.get('email') ?? '' }));
		if (p === '/auth/password/forgot' && method === 'POST') return this.done(await this.forgot(c, body));
		if (p === '/auth/password/reset' && method === 'GET') return this.done(await this.resetPage(c, token));
		if (p === '/auth/password/reset' && method === 'POST') return this.done(await this.reset(c, token, body));
		if (p === '/auth/password/choose' && method === 'POST') return this.done((await useEmailSignin(this.store, this.kit, c, body, 'password', p)) || this.expired(c));
		return false;
	}

	private done(_: unknown): true {
		return true;
	}

	// ---- pages ----

	/** The email and password form, as the sign-in page shows it under the other ways to sign in. */
	static form(next: string, email = '', primary = true): Html {
		const q = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
		return html`<form method="post" action="/auth/password" class="password-form" data-password-signin>
				<input type="hidden" name="next" value="${next}">
				<label>Email <input type="email" name="email" required maxlength="254" autocomplete="username" value="${email}"></label>
				<label>Password <input type="password" name="password" required maxlength="256" autocomplete="current-password"></label>
				<button class="${primary ? 'primary ' : ''}wide" type="submit">Sign in with email</button>
			</form>
			<p class="small muted password-links"><a href="/auth/password/new${q}" data-password-register>Create an account with your email</a> · <a href="/auth/password/forgot">Forgot your password?</a></p>`;
	}

	private signInPage(c: C, next: string, o: { email?: string; error?: string; notice?: string }, status = 200) {
		this.kit.page(
			c,
			'Sign in with email',
			html`<section class="card">
				<h1>Sign in with <em>email</em></h1>
				${o.notice ? html`<p class="notice-text" data-notice>${o.notice}</p>` : ''}
				${o.error ? html`<p class="error" data-error-shown>${o.error}</p>` : ''}
				${PasswordRoutes.form(next, o.email)}
				<p class="small"><a href="/?next=${encodeURIComponent(next)}">Other ways to sign in</a></p>
			</section>`,
			{ narrow: true, status }
		);
	}

	private registerPage(c: C, next: string, o: { email?: string; error?: string }, status = 200) {
		this.kit.page(
			c,
			'Create an account',
			html`<section class="card">
				<h1>Create an account with <em>email</em></h1>
				<p>Choose a password of at least ${PASSWORD_MIN} characters. We'll email you a link to confirm the address; then you choose your name and${this.kit.passkeysOptional ? ', if you want one,' : ''} make a passkey, which confirms what you do to a machine.</p>
				${o.error ? html`<p class="error" data-error-shown>${o.error}</p>` : ''}
				<form method="post" action="/auth/password/new" data-password-new>
					<input type="hidden" name="next" value="${next}">
					<label>Email <input type="email" name="email" required maxlength="254" autocomplete="email" value="${o.email ?? ''}"></label>
					<label>Password <input type="password" name="password" required minlength="${PASSWORD_MIN}" maxlength="256" autocomplete="new-password"></label>
					<button class="primary wide" type="submit">Email me a link</button>
				</form>
				<p class="small"><a href="/auth/password${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}">I have an account</a></p>
			</section>`,
			{ narrow: true, status }
		);
	}

	private sentPage(c: C, email: string, text: string) {
		this.kit.page(
			c,
			'Check your email',
			html`<section class="card notice" data-mail-sent>
				<h1>Check your <em>email</em></h1>
				<p>${text}</p>
				<p class="muted small">Sent to <strong>${email}</strong>. Nothing there after a few minutes? Look in spam, or <a href="/auth/password/new">try again</a>.</p>
			</section>`,
			{ narrow: true }
		);
	}

	private forgotPage(c: C, o: { email?: string; error?: string }, status = 200) {
		this.kit.page(
			c,
			'Forgot your password',
			html`<section class="card">
				<h1>Forgot your <em>password</em>?</h1>
				<p>We'll email you a link to choose a new one. It works for an hour.</p>
				${o.error ? html`<p class="error" data-error-shown>${o.error}</p>` : ''}
				<form method="post" action="/auth/password/forgot" data-password-forgot>
					<label>Email <input type="email" name="email" required maxlength="254" autocomplete="email" value="${o.email ?? ''}"></label>
					<button class="primary wide" type="submit">Email me a link</button>
				</form>
				<p class="small"><a href="/auth/password">Back to sign in</a></p>
			</section>`,
			{ narrow: true, status }
		);
	}

	private expired(c: C) {
		this.kit.message(c, 410, 'Link expired', html`This link has expired or was already used. <a href="/auth/password">Sign in</a>, or ask for a new link from there.`);
	}

	// ---- signing in ----

	private async signIn(c: C, body: Record<string, unknown>, next: string) {
		const email = normalEmail(body.email);
		const password = String(body.password ?? '');
		const again = (status: number, error: string) => this.signInPage(c, next, { email: email ?? String(body.email ?? '').slice(0, 254), error }, status);
		const busy = this.tries.wait(c.ip) || (email ? this.wrong.wait(email) : 0);
		if (busy) {
			c.res.setHeader('retry-after', String(busy));
			return again(429, `Too many tries for now. Try again in ${minutes(busy)}, or set a new password.`);
		}
		this.tries.note(c.ip);
		if (!email || !password) return again(400, 'Enter your email address and your password.');
		const identity = await this.store.getPasswordIdentity(email);
		if (!(await checkPassword(password.slice(0, 256), identity?.hash))) {
			this.wrong.note(email);
			return again(401, "That email and password don't match.");
		}
		if (!identity!.verified_at) {
			// The right password for an address nobody has confirmed: send its link again.
			await this.sendLink(c, identity!, 'verify', next).catch((err) => void console.error('mail: confirm link:', (err as Error).message));
			return this.sentPage(c, email, 'Confirm your email address first: open the link we just sent you, within a day.');
		}
		await this.signedIn(c, identity!, next);
	}

	/** A confirmed identity, with its password: sign its user in, or hold it while they make an account. */
	private signedIn(c: C, identity: PasswordIdentity, next: string) {
		return signInEmail(this.store, this.kit, c, identity, next, 'password');
	}

	// ---- registering and confirming ----

	private async register(c: C, body: Record<string, unknown>, next: string) {
		const email = normalEmail(body.email);
		const password = String(body.password ?? '');
		const shown = email ?? String(body.email ?? '').trim().slice(0, 254);
		if (!email) return this.registerPage(c, next, { email: shown, error: 'That email address does not look right.' }, 400);
		const problem = passwordProblem(password, email);
		if (problem) return this.registerPage(c, next, { email, error: problem }, 400);
		const busy = this.mailWait(c, email);
		if (busy) return this.registerPage(c, next, { email, error: `Too many emails for now. Try again in ${minutes(busy)}.` }, 429);
		const identity = await this.store.registerPassword(email, await hashPassword(password));
		try {
			if (identity) {
				await this.sendLink(c, identity, 'verify', next);
				await this.store.audit('password.registered', { ip: c.ip, detail: { email } });
			} else {
				// Already confirmed: say nothing different here, and tell its owner instead.
				this.noteMail(c, email);
				await this.mailer.send({
					to: email,
					subject: `Your ${this.brandName} account`,
					text: `Someone tried to make an account on ${this.brandName} with this email address, but it already has one.\n\nSign in: ${this.origin}/auth/password\nForgot your password? ${this.origin}/auth/password/forgot\n\nIf it wasn't you, you can ignore this email.\n`
				});
			}
		} catch (err) {
			console.error('mail: confirm link:', (err as Error).message);
			return this.registerPage(c, next, { email, error: "We couldn't send the email just now. Try again in a few minutes." }, 502);
		}
		this.sentPage(c, email, "Open the link we've sent you to confirm your email address, within a day. It asks for the password you just chose.");
	}

	private async confirmPage(c: C, token: string, o: { error?: string; status?: number } = {}) {
		const found = token ? await this.store.peekPasswordToken(token, 'verify') : undefined;
		if (!found) return this.expired(c);
		this.kit.page(
			c,
			'Confirm your email',
			html`<section class="card">
				<h1>Confirm your <em>email</em></h1>
				<p>Enter the password you chose for <strong>${found.identity.email}</strong>.</p>
				${o.error ? html`<p class="error" data-error-shown>${o.error}</p>` : ''}
				<form method="post" action="/auth/password/confirm" data-password-confirm>
					<input type="hidden" name="token" value="${token}">
					<input type="email" name="email" value="${found.identity.email}" autocomplete="username" hidden>
					<label>Password <input type="password" name="password" required maxlength="256" autocomplete="current-password"></label>
					<button class="primary wide" type="submit">Confirm and sign in</button>
				</form>
			</section>`,
			{ narrow: true, status: o.status }
		);
	}

	/** The password proves who registered; the link proves the address is theirs. Both, and it is confirmed. */
	private async confirm(c: C, token: string, body: Record<string, unknown>) {
		const found = token ? await this.store.peekPasswordToken(token, 'verify') : undefined;
		if (!found) return this.expired(c);
		const email = found.identity.email;
		const busy = this.tries.wait(c.ip) || this.wrong.wait(email);
		if (busy) {
			c.res.setHeader('retry-after', String(busy));
			return this.confirmPage(c, token, { error: `Too many tries for now. Try again in ${minutes(busy)}.`, status: 429 });
		}
		this.tries.note(c.ip);
		if (!(await checkPassword(String(body.password ?? '').slice(0, 256), found.identity.hash))) {
			this.wrong.note(email);
			return this.confirmPage(c, token, { error: "That isn't the password you chose. Forgotten it? Create the account again with a new one.", status: 401 });
		}
		if (!(await this.store.takePasswordToken(found.id))) return this.expired(c);
		await this.store.confirmPasswordEmail(found.identity.id);
		await this.store.audit('password.confirmed', { userId: found.identity.user_id ?? undefined, ip: c.ip, detail: { email } });
		await this.signedIn(c, { ...found.identity, verified_at: Date.now() }, found.next);
	}

	// ---- a new password ----

	private async forgot(c: C, body: Record<string, unknown>) {
		const email = normalEmail(body.email);
		if (!email) return this.forgotPage(c, { email: String(body.email ?? '').trim().slice(0, 254), error: 'That email address does not look right.' }, 400);
		const busy = this.mailWait(c, email);
		if (busy) return this.forgotPage(c, { email, error: `Too many emails for now. Try again in ${minutes(busy)}.` }, 429);
		const identity = await this.store.getPasswordIdentity(email);
		// Only a confirmed address gets a link, sent without the response waiting on it, so the page
		// (and its timing) is the same either way: nothing here tells a caller which branch ran.
		if (identity?.verified_at) {
			this.sendLink(c, identity, 'reset')
				.then(() => this.store.audit('password.reset_sent', { userId: identity.user_id ?? undefined, ip: c.ip, detail: { email } }))
				.catch((err) => void console.error('mail: reset link:', (err as Error).message));
		}
		this.sentPage(c, email, "If there's an account with this email address, we've sent it a link to choose a new password. It works for an hour.");
	}

	private async resetPage(c: C, token: string, o: { error?: string; status?: number } = {}) {
		const found = token ? await this.store.peekPasswordToken(token, 'reset') : undefined;
		if (!found) return this.expired(c);
		this.kit.page(
			c,
			'Choose a new password',
			html`<section class="card">
				<h1>Choose a new <em>password</em></h1>
				<p>For <strong>${found.identity.email}</strong>: at least ${PASSWORD_MIN} characters. Everywhere you're signed in is signed out.</p>
				${o.error ? html`<p class="error" data-error-shown>${o.error}</p>` : ''}
				<form method="post" action="/auth/password/reset" data-password-reset>
					<input type="hidden" name="token" value="${token}">
					<input type="email" name="email" value="${found.identity.email}" autocomplete="username" hidden>
					<label>New password <input type="password" name="password" required minlength="${PASSWORD_MIN}" maxlength="256" autocomplete="new-password"></label>
					<button class="primary wide" type="submit">Set password</button>
				</form>
			</section>`,
			{ narrow: true, status: o.status }
		);
	}

	private async reset(c: C, token: string, body: Record<string, unknown>) {
		const found = token ? await this.store.peekPasswordToken(token, 'reset') : undefined;
		if (!found) return this.expired(c);
		const password = String(body.password ?? '');
		const problem = passwordProblem(password, found.identity.email);
		if (problem) return this.resetPage(c, token, { error: problem, status: 400 });
		const hash = await hashPassword(password);
		if (!(await this.store.takePasswordToken(found.id))) return this.expired(c);
		await this.store.setPassword(found.identity.id, hash);
		if (found.identity.user_id) await this.kit.endSessions(found.identity.user_id, c.ip);
		await this.store.audit('password.reset', { userId: found.identity.user_id ?? undefined, ip: c.ip, detail: { email: found.identity.email } });
		this.kit.redirect(c, `/auth/password?reset=1&email=${encodeURIComponent(found.identity.email)}`);
	}

	// ---- mail ----

	/** Seconds until this browser may have another link sent to `email`, or 0. */
	private mailWait(c: C, email: string): number {
		const busy = this.mailFrom.wait(c.ip) || this.mailTo.wait(email);
		if (busy) c.res.setHeader('retry-after', String(busy));
		return busy;
	}

	private noteMail(c: C, email: string) {
		this.mailFrom.note(c.ip);
		this.mailTo.note(email);
	}

	/** Mails a link to confirm the address (`verify`) or to choose a new password (`reset`); each new one replaces the last. */
	private async sendLink(c: C, identity: PasswordIdentity, kind: 'verify' | 'reset', next = '/') {
		if (this.mailWait(c, identity.email)) return;
		this.noteMail(c, identity.email);
		const token = await this.store.newPasswordToken(identity.id, kind, kind === 'verify' ? VERIFY_TTL : RESET_TTL, next);
		const link = `${this.origin}/auth/password/${kind === 'verify' ? 'confirm' : 'reset'}?token=${token}`;
		await this.mailer.send(
			kind === 'verify'
				? {
						to: identity.email,
						subject: `Confirm your email for ${this.brandName}`,
						text: `Someone, hopefully you, is making an account on ${this.brandName} with this email address.\n\nConfirm it within a day:\n${link}\n\nIt asks for the password you chose. If it wasn't you, you can ignore this email.\n`
					}
				: {
						to: identity.email,
						subject: `Choose a new ${this.brandName} password`,
						text: `Someone, hopefully you, asked to choose a new password for ${this.brandName}.\n\nChoose one within an hour:\n${link}\n\nIf it wasn't you, you can ignore this email: your password stays as it is.\n`
					}
		);
	}
}

/**
 * A confirmed email identity has signed in, with its password or a mailed link: sign its user in, or
 * hold it while they make an account (WHC_SIGNUP, an invite) or link one from before. Someone signed
 * in as another account is asked what they meant (choicePage), with a fresh sign-in token that keeps
 * the choice open; someone already signed in as it just goes on.
 */
export async function signInEmail<C extends PasswordCtx>(
	store: Store,
	kit: Pick<PasswordKit<C>, 'page' | 'redirect' | 'message' | 'signIn' | 'hold'>,
	c: C,
	identity: PasswordIdentity,
	next: string,
	via: 'password' | 'email-link'
) {
	if (c.auth) {
		if (identity.user_id === c.auth.user.id) return kit.redirect(c, next);
		const token = await store.newPasswordToken(identity.id, 'signin', CHOICE_TTL, next);
		return choicePage(kit, c, identity, token, '/auth/password/choose');
	}
	if (!identity.user_id) return kit.hold(c, identity, next);
	const user = await store.getUser(identity.user_id);
	if (!user || user.disabled_at) return kit.message(c, 403, 'Account disabled', 'This account has been disabled. Ask an admin.');
	await kit.signIn(c, user, next, via);
}

/** The signed-in account, as the choice names it: its GitHub login, or its name. */
const accountName = (user: User) => (user.github_login ? `@${user.github_login}` : user.name);

/** Whether the signed-in account can take `identity` as its email: nobody has it, and the account has none yet. */
const canAdd = (user: User, identity: PasswordIdentity) => !identity.user_id && !user.password_email;

/**
 * An email sign-in for someone signed in as another account: switch to the email's account (or make
 * one), or add the email to the account they're in. `token` carries the sign-in, unspent, to `action`.
 */
export function choicePage<C extends PasswordCtx>(kit: Pick<PasswordKit<C>, 'page'>, c: C, identity: PasswordIdentity, token: string, action: string) {
	const user = c.auth!.user;
	const me = accountName(user);
	const add = canAdd(user, identity);
	const choice = (value: string, label: string, primary: boolean, attr: string) =>
		html`<form method="post" action="${action}" data-email-${attr}>
			<input type="hidden" name="token" value="${token}">
			<input type="hidden" name="choice" value="${value}">
			<button class="${primary ? 'primary ' : ''}wide" type="submit">${label}</button>
		</form>`;
	kit.page(
		c,
		'Switch accounts',
		html`<section class="card" data-email-choice>
			<h1>You're signed in as <em>${me}</em></h1>
			<p>Switch to <strong>${identity.email}</strong>${add ? html`, or add this email to ${me}` : ''}?</p>
			${add
				? ''
				: html`<p class="muted small">${identity.user_id ? html`${identity.email} signs in to another account.` : html`${me} signs in with ${user.password_email} already.`}</p>`}
			${choice('switch', `Switch to ${identity.email}`, true, 'switch')}
			${add ? choice('add', `Add this email to ${me}`, false, 'add') : ''}
			${add ? html`<p class="muted small">Adding it asks for your passkey.</p>` : ''}
			<p class="small"><a href="/">Stay signed in as ${me}</a></p>
		</section>`,
		{ narrow: true }
	);
}

/**
 * Uses a sign-in token from `body`, a mailed link or the choice a password sign-in left open (at
 * `action`): signs its email in, or does what someone signed in as another account chose: `switch`
 * signs them out and signs the email in, `add` adds it to their account once their passkey confirms.
 * Until they choose, the page asks (choicePage) and the token stays unspent. False when the token
 * has expired or was used.
 */
export async function useEmailSignin<C extends PasswordCtx>(
	store: Store,
	kit: Pick<PasswordKit<C>, 'page' | 'redirect' | 'message' | 'signIn' | 'hold' | 'signOut' | 'stepup' | 'addEmail'>,
	c: C,
	body: Record<string, unknown>,
	via: 'password' | 'email-link',
	action: string
): Promise<boolean> {
	const token = String(body.token ?? '');
	const found = token ? await store.peekPasswordToken(token, 'signin') : undefined;
	if (!found) return false;
	const { identity, next } = found;
	const from = c.auth && identity.user_id !== c.auth.user.id ? c.auth.user : undefined;
	const choice = from && (body.choice === 'switch' || (body.choice === 'add' && canAdd(from, identity))) ? body.choice : undefined;
	if (from && !choice) return choicePage(kit, c, identity, token, action), true;
	if (choice === 'add' && !(await kit.stepup(c, body, `add ${identity.email} to your account`))) return true;
	if (!(await store.takePasswordToken(found.id))) return false;
	if (!identity.verified_at) await store.confirmEmailBySignin(identity.id);
	const confirmed = { ...identity, verified_at: identity.verified_at ?? Date.now() };
	if (via === 'email-link') await store.audit('email_link.used', { userId: identity.user_id ?? undefined, ip: c.ip, detail: { email: identity.email } });
	if (from) await store.audit('account.email_choice', { userId: from.id, ip: c.ip, detail: { email: identity.email, choice, via } });
	if (choice === 'add') {
		if (!(await kit.addEmail(c, confirmed))) kit.message(c, 409, 'Not added', `${identity.email} signs in to another account now, so it can't be added to ${accountName(from!)}.`);
		else kit.redirect(c, next);
		return true;
	}
	if (choice === 'switch') await kit.signOut(c);
	await signInEmail(store, kit, c, confirmed, next, via);
	return true;
}
