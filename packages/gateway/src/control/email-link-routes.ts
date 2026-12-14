// Signing in with a link mailed to an email address (docs/deploy.md, "Email link"), at
// /auth/email-link: enter the address, open the link within a quarter of an hour, once. It shares the
// email identity, its links and its mail limits with email and password sign-in (password-routes.ts),
// so one address is one identity whichever way it signs in. Like every way of signing in it only says
// who you are: making the account (WHC_SIGNUP, an invite, a passkey) is the control plane's.
import type { Mailer } from '../mail.js';
import { normalEmail } from '../password.js';
import { safeNext } from '../relay/relay.js';
import { MIN, type Store } from '../store.js';
import { AccessLimiter } from './access.js';
import { html, type Html } from './html.js';
import { choicePage, PASSWORD_LIMITS, useEmailSignin, type PasswordCtx, type PasswordKit } from './password-routes.js';

/** How long a sign-in link works. */
export const LINK_TTL = 15 * MIN;

const minutes = (s: number) => `${Math.ceil(s / 60)} minute${s > 60 ? 's' : ''}`;

/** The mail limits, shared with email and password sign-in when that is on too, so neither doubles the other's. */
export interface MailLimits {
	mailFrom: AccessLimiter;
	mailTo: AccessLimiter;
}

export class EmailLinkRoutes<C extends PasswordCtx> {
	readonly limits: MailLimits;

	constructor(
		private store: Store,
		private mailer: Mailer,
		private kit: Pick<PasswordKit<C>, 'page' | 'redirect' | 'message' | 'signIn' | 'hold' | 'signOut' | 'stepup' | 'addEmail'>,
		/** The gateway's origin, for the links it mails, and its name, for their subject. */
		private origin: string,
		private brandName: string,
		limits?: MailLimits,
		now: () => number = Date.now
	) {
		this.limits = limits ?? { mailFrom: new AccessLimiter(PASSWORD_LIMITS.mailFrom, now), mailTo: new AccessLimiter(PASSWORD_LIMITS.mailTo, now) };
	}

	sweep() {
		this.limits.mailFrom.sweep();
		this.limits.mailTo.sweep();
	}

	/** Handles /auth/email-link and what is under it; false for any other path. */
	async handle(c: C, method: string, p: string, body: Record<string, unknown>): Promise<boolean> {
		const next = safeNext(String((method === 'POST' ? body.next : c.url.searchParams.get('next')) ?? '/'));
		const token = String((method === 'POST' ? body.token : c.url.searchParams.get('token')) ?? '');
		if (p === '/auth/email-link' && method === 'GET') return this.done(this.requestPage(c, next, { email: c.url.searchParams.get('email') ?? '' }));
		if (p === '/auth/email-link' && method === 'POST') return this.done(await this.request(c, body, next));
		if (p === '/auth/email-link/signin' && method === 'GET') return this.done(await this.signInPage(c, token));
		if (p === '/auth/email-link/signin' && method === 'POST') return this.done((await useEmailSignin(this.store, this.kit, c, body, 'email-link', p)) || this.expired(c));
		return false;
	}

	private done(_: unknown): true {
		return true;
	}

	// ---- pages ----

	/** The form that asks for a link, as the sign-in page shows it under the other ways to sign in. */
	static form(next: string, email = '', primary = true): Html {
		return html`<form method="post" action="/auth/email-link" class="password-form" data-email-link-signin>
			<input type="hidden" name="next" value="${next}">
			<label>Email <input type="email" name="email" required maxlength="254" autocomplete="email" value="${email}"></label>
			<button class="${primary ? 'primary ' : ''}wide" type="submit">Email me a sign-in link</button>
		</form>`;
	}

	private requestPage(c: C, next: string, o: { email?: string; error?: string }, status = 200) {
		this.kit.page(
			c,
			'Sign in with a link',
			html`<section class="card">
				<h1>Sign in with a <em>link</em></h1>
				<p>We'll email you a link that signs you in. It works once, for ${LINK_TTL / MIN} minutes.</p>
				${o.error ? html`<p class="error" data-error-shown>${o.error}</p>` : ''}
				${EmailLinkRoutes.form(next, o.email)}
				<p class="small"><a href="/?next=${encodeURIComponent(next)}">Other ways to sign in</a></p>
			</section>`,
			{ narrow: true, status }
		);
	}

	private expired(c: C) {
		this.kit.message(c, 410, 'Link expired', html`This link has expired or was already used. <a href="/auth/email-link">Ask for a new one</a>.`);
	}

	/**
	 * Opening the link only shows a button: mail scanners fetch links, and one that signed in on GET
	 * would be spent before its owner clicked it. Someone signed in as another account is asked
	 * whether to switch to this one or add the email to theirs (choicePage), still without spending it.
	 */
	private async signInPage(c: C, token: string) {
		const found = token ? await this.store.peekPasswordToken(token, 'signin') : undefined;
		if (!found) return this.expired(c);
		if (c.auth && found.identity.user_id !== c.auth.user.id) return choicePage(this.kit, c, found.identity, token, '/auth/email-link/signin');
		this.kit.page(
			c,
			'Sign in',
			html`<section class="card">
				<h1>Sign in as <em>${found.identity.email}</em></h1>
				<form method="post" action="/auth/email-link/signin" data-email-link-confirm>
					<input type="hidden" name="token" value="${token}">
					<button class="primary wide" type="submit">Sign in</button>
				</form>
			</section>`,
			{ narrow: true }
		);
	}

	// ---- asking for a link, and using it ----

	private async request(c: C, body: Record<string, unknown>, next: string) {
		const email = normalEmail(body.email);
		if (!email) return this.requestPage(c, next, { email: String(body.email ?? '').trim().slice(0, 254), error: 'That email address does not look right.' }, 400);
		const busy = this.limits.mailFrom.wait(c.ip) || this.limits.mailTo.wait(email);
		if (busy) {
			c.res.setHeader('retry-after', String(busy));
			return this.requestPage(c, next, { email, error: `Too many emails for now. Try again in ${minutes(busy)}.` }, 429);
		}
		this.limits.mailFrom.note(c.ip);
		this.limits.mailTo.note(email);
		// Every address gets a link, whether it has an account or not, so the page says nothing about which.
		const identity = await this.store.emailIdentity(email);
		const token = await this.store.newPasswordToken(identity.id, 'signin', LINK_TTL, next);
		const link = `${this.origin}/auth/email-link/signin?token=${token}`;
		try {
			await this.mailer.send({
				to: email,
				subject: `Sign in to ${this.brandName}`,
				text: `Someone, hopefully you, asked to sign in to ${this.brandName} with this email address.\n\nSign in within ${LINK_TTL / MIN} minutes:\n${link}\n\nThe link works once. If it wasn't you, you can ignore this email.\n`
			});
		} catch (err) {
			console.error('mail: sign-in link:', (err as Error).message);
			return this.requestPage(c, next, { email, error: "We couldn't send the email just now. Try again in a few minutes." }, 502);
		}
		this.kit.page(
			c,
			'Check your email',
			html`<section class="card notice" data-mail-sent>
				<h1>Check your <em>email</em></h1>
				<p>Open the link we've sent you to sign in. It works once, for ${LINK_TTL / MIN} minutes.</p>
				<p class="muted small">Sent to <strong>${email}</strong>. Nothing there after a few minutes? Look in spam, or <a href="/auth/email-link">try again</a>.</p>
			</section>`,
			{ narrow: true }
		);
	}
}
