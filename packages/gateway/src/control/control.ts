// The control plane at the gateway's own origin: sign-in, invites, My machines, pairing approval,
// activity, account and admin (design.md).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { BRAND } from '../brand.js';
import { MtlsAuthority, mtlsCsrMessage, type MtlsClientRole } from '../gateway/mtls.js';
import { controlOrigin, isOrigin, relayOrigin, relayWildcard, type Config, type SoonArea } from '../config.js';
import { fits } from '../entitlements/resolve.js';
import type { Entitlements } from '../entitlements/service.js';
import { GithubError, machineReady, pkceChallenge, type Github, type GithubIdentity } from '../github.js';
import { OidcError, signupDomainAllowed, type Oidc, type OidcIdentity } from '../oidc.js';
import type { Mailer } from '../mail.js';
import { dollars, IDLE_STOP, SIZES, isPlan, isSize, type Crew } from '../hosted/catalog.js';
import { Hosted, HOSTED_SOON, HostedError, MOVING, pairing, type FleetSpend } from '../hosted/hosted.js';
import { LAUNCH_REQUEST_ID, MateLaunches, checkMateAsk } from '../hosted/mate-launch.js';
import {
	MAX_MATE_COMPUTERS,
	PENDING_PINS_MS,
	fingerprint,
	isChallengeFor,
	mateListChallenge,
	mateListContent,
	normalizeCode,
	parseMateList,
	passkeyFingerprint,
	pinsListChallenge,
	sessionBindingChallenge,
	machineSlug,
	newPairingKey,
	pairingKeyChallenge,
	pairingKeyHash,
	sshShortCode,
	verify,
	type MateComputer,
	type PinnedPasskey
} from '../protocol.js';
import { parseCookies, safeNext, type Relay } from '../relay/relay.js';
import { isE2EClientKey } from '../e2e.js';
import { CHALLENGE_WAIT_MS, VERIFY_WAIT_MS, pinList, type DeviceLink, type Hub } from '../relay/hub.js';
import {
	CONTROL_ABSOLUTE,
	PAIRING_KEY_TTL,
	STEPUP_FRESH,
	type AccessRequest,
	type Device,
	type GithubSignin,
	type HostedMachine,
	type Invite,
	type Mate,
	type OidcSignin,
	type Pairing,
	type PasswordIdentity,
	type PasswordSignin,
	type Passkey,
	type Session,
	type Store,
	type User
} from '../store.js';
import {
	avatar,
	billingPage,
	spendNotice,
	computerBaseName,
	firstmateLinkRole,
	hostedCard,
	linkedComputerCard,
	neverPairedNote,
	hostedPage,
	hostedStatus,
	mateHandPage,
	mateLaunchPage,
	mateNewPage,
	mateDraftPath,
	onIt,
	statsStrip,
	type LinkedComputerView,
	type MachineView,
	type MateView
} from './fleet.js';
import { ago, appFramePage, html, icon, layout, manifest, offlinePage, raw, when, type Crumb, type Html, type SwitcherFleet, type V1Menu } from './html.js';
import { Flashes, OnceForms } from './once.js';
import { AccessLimiter, SIGNUP_LIMITS, accessForm, checkRequest } from './access.js';
import type { ManagedSite } from './managed-site.js';
import { cloudOff, launchPage, localPage, SOON, startPage, type CloudOff } from './onboarding.js';
import { soonArea, soonPage } from './soon.js';
import { connectedNow, connectedNowBody } from './connected.js';
import { readyChoices } from '../hosted/agents.js';
import type { MateLink } from '../matelink.js';
import { Passkeys, pinnable } from './webauthn.js';
import type { Teams } from '../teams/service.js';
import { DEMO_PEOPLE, type Demo } from '../teams/demo.js';
import { FleetRoutes } from './fleet-routes.js';
import { shipStatusOn } from './firstmates.js';
import { connectToFleets } from './firstmates.js';
import type { FleetOf } from '../teams/fleets.js';
import type { Comms } from '../comms/comms.js';
import { CommsLive, LIVE_PATH } from '../comms/live.js';
import { TeamRoutes } from './team-routes.js';
import { Reviews } from '../teams/review-board.js';
import type { KnowledgeAccess } from '../teams/knowledge.js';
import { PasswordRoutes } from './password-routes.js';
import { EmailLinkRoutes } from './email-link-routes.js';
import { EventRoutes, type EventsKit } from './event-routes.js';
import { movedPage, MOVED } from './permissions.js';
import type { UsageMetrics } from '../usage-metrics.js';
import { V1Routes } from './v1-routes.js';
import type { Notifications } from '../notify/notifications.js';
import { connectPage, connectedPage, LOCAL_WHEELHOUSE, pairKeyPage } from './v1.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A fleet's address, as /pair carries it to tick that fleet on approval. */
const FLEET_HINT = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** An origin a page's form may end up at besides this one (send's formAction), IPv6 loopback included. */
const FORM_ORIGIN = /^https?:\/\/([a-z0-9.-]+|\[::1\])(:\d{1,5})?$/i;

/** The user's passkeys a machine can pin (protocol.md §2.1). */
const pinnables = (passkeys: Passkey[]): PinnedPasskey[] => passkeys.map(pinnable).filter((p): p is PinnedPasskey => !!p);

export const SESSION_COOKIE = '__Host-whc_session';
/** A GitHub sign-in under way (design.md, "Sign-in"). */
export const GITHUB_COOKIE = '__Host-whc_github';
const GITHUB_TAKEN = 'This GitHub account already has an account here. Sign in again.';
/** An OpenID Connect sign-in under way, Google's or the gateway's own provider's (design.md, "Single sign-on"). */
export const OIDC_COOKIE = '__Host-whc_oidc';
/** A confirmed email sign-in with no account yet (design.md, "Email and password"). */
export const PASSWORD_COOKIE = '__Host-whc_password';
/** The fleet someone last opened, where signing in takes them back to (docs/design.md, "Fleetyard opens on your fleet"). */
export const FLEET_COOKIE = '__Host-whc_fleet';

/** A way to sign in with OpenID Connect, at /auth/<id>: Google, or the gateway's own provider (`oidc`). */
export interface SsoProvider {
	id: 'google' | 'oidc';
	oidc: Oidc;
}

/**
 * A sign-in held while its owner makes an account here or links one from before: GitHub's, an
 * OpenID Connect provider's, or a confirmed email and password (design.md, "Accounts and sign-in").
 */
type Pending =
	| (GithubSignin & { kind: 'github'; github_id: number; github_login: string })
	| (OidcSignin & { kind: 'oidc'; oidc_issuer: string; oidc_subject: string })
	| (PasswordSignin & { kind: 'password' });

/** Machines' own origins (protocol.md §12.1), on a gateway that routes browsers' TLS to them. */
export interface MachineOrigins {
	/** A machine's app origin, from its label. */
	origin(label: string): string;
	/** Every machine's origins, as a CSP source. */
	source: string;
}

const splitEmails = (emails: string) => emails.split(',').filter(Boolean);

const NO_VERIFIED_EMAIL = 'Your GitHub account has no verified email address. Verify one on GitHub, then reload this page.';

/** A wait in seconds, as people say it: minutes up to two hours, hours after. */
const waitText = (s: number) => (s < 2 * 3600 ? `${Math.ceil(s / 60)} minute${s > 60 ? 's' : ''}` : `${Math.ceil(s / 3600)} hours`);

const STATIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'static');
const SITE_TYPES: Record<string, string> = {
	'.webp': 'image/webp',
	'.jpg': 'image/jpeg',
	'.mp4': 'video/mp4',
	'.vtt': 'text/vtt; charset=utf-8'
};
const STATIC_TYPES: Record<string, string> = {
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.woff2': 'font/woff2'
};

interface Ctx {
	req: IncomingMessage;
	res: ServerResponse;
	url: URL;
	ip: string;
	auth?: { session: Session; user: User };
	/** Signed in with GitHub, an OpenID Connect provider or an email and password, but with no account here yet: making one, or linking one from before. */
	pending?: Pending;
	/** The fleets the signed-in user is in, for the menu's switcher (docs/design.md, "Fleets"). */
	fleets?: SwitcherFleet[];
	/** Fleetyard v1's menu for the signed-in user (config.console). */
	v1?: V1Menu;
}

export class Control {
	readonly passkeys: Passkeys;
	/** How often anyone may ask for an invite (access.ts). */
	readonly access = new AccessLimiter();
	/** How many accounts open sign-up makes, per address and overall (access.ts). */
	readonly signups = new AccessLimiter(SIGNUP_LIMITS);
	/** The admin's New invite form: one invite per form, however often it is sent (once.ts). */
	private inviteForms = new OnceForms<string>();
	/** An invite's link, shown once on the admin page the POST that made it redirects to. */
	private createdInvites = new Flashes<{ link: string; note: string }>();
	private csp: string;
	private cspDirectives: string[];
	/** static/sw.js with the shell's version filled in. */
	private serviceWorker: string;
	/** The old team pages' addresses, which go to the fleet's comms, and saving crew switches (docs/teams.md). */
	private teamRoutes?: TeamRoutes<Ctx>;
	/** Fleets first: making one, its people, and joining one (docs/design.md, "Fleets"). */
	private fleetRoutes?: FleetRoutes<Ctx>;
	private commsLive?: CommsLive;
	/** Each fleet's event sources (docs/events.md), on a gateway with a capture host. */
	private eventRoutes?: EventRoutes<Ctx>;
	/** Mate lists waiting for the passkey that signs them, by ceremony (protocol.md §6.8). */
	private mateSignings = new Map<string, { userId: string; keyId: string; machineId: string; action: 'approve' | 'remove'; version: number; content: string; allow: string[] }>();
	/** Pairing keys waiting for the passkey that makes them, by ceremony (protocol.md §3.7): shown only once signed. */
	private pairingKeySignings = new Map<string, { sessionId: string; key: string }>();
	/** Mate launches waiting for the passkey that approves them, by ceremony, with the first mate list it signs, if any. */
	private launchSignings = new Map<string, { userId: string; launchId: string; content?: string; allow: string[] }>();
	private mateLaunches: MateLaunches;
	/** Email and password sign-in (WHC_PASSWORD_SIGNIN, or `password` in WHC_SIGNIN), at /auth/password. */
	readonly passwords?: PasswordRoutes<Ctx>;
	/** Signing in with a link mailed to an email address (`magic-link` in WHC_SIGNIN), at /auth/email-link. */
	readonly emailLinks?: EmailLinkRoutes<Ctx>;
	/** Fleetyard v1's console (WHC_CONSOLE=v1, docs/design.md, "Fleetyard v1"): Account, Fleets and Admin only. */
	readonly v1?: V1Routes<Ctx>;

	constructor(
		private config: Config,
		private store: Store,
		private hub: Hub,
		private relay: Relay,
		private hosted: Hosted,
		private entitlements: Entitlements,
		private github?: Github,
		private mateLink?: MateLink,
		private mtlsAuthority?: MtlsAuthority,
		private revokeMtls: (serial: string) => void = () => {},
		teams?: Teams,
		reviews?: Reviews,
		private demo?: Demo,
		private managedSite?: ManagedSite,
		/** Signing in with OpenID Connect: Google first, then the gateway's own provider, as configured. */
		private sso: SsoProvider[] = [],
		private machineOrigins?: MachineOrigins,
		/** How mail goes out; email and password sign-in needs it. */
		private mailer?: Mailer,
		knowledge?: KnowledgeAccess,
		events?: EventsKit,
		private usageMetrics?: UsageMetrics
	) {
		this.passkeys = new Passkeys(config, store);
		if (config.passwordSignin && mailer) {
			this.passwords = new PasswordRoutes<Ctx>(
				store,
				mailer,
				{
					page: (c, title, body, opts) => this.page(c, title, body, opts),
					redirect: (c, location) => this.redirect(c, location),
					message: (c, status, title, text) => this.message(c, status, title, text),
					signIn: (c, user, next, via) => this.passwordSignIn(c, user, next, via),
					hold: (c, identity, next) => this.holdPassword(c, identity, next),
					passkeysOptional: this.config.passkeys === 'optional',
					endSessions: async (userId, ip) => {
						await this.store.endAllSessions(userId);
						await this.relay.endSessions({ userId }, 'password_reset', ip);
					},
					signOut: (c) => this.switchOut(c),
					stepup: (c, body, what) => this.stepup(c, body, what),
					addEmail: (c, identity) => this.addEmail(c, identity)
				},
				controlOrigin(config),
				config.rpName
			);
		}
		if (config.magicLinkSignin && mailer) {
			this.emailLinks = new EmailLinkRoutes<Ctx>(
				store,
				mailer,
				{
					page: (c, title, body, opts) => this.page(c, title, body, opts),
					redirect: (c, location) => this.redirect(c, location),
					message: (c, status, title, text) => this.message(c, status, title, text),
					signIn: (c, user, next, via) => this.passwordSignIn(c, user, next, via),
					hold: (c, identity, next) => this.holdPassword(c, identity, next),
					signOut: (c) => this.switchOut(c),
					stepup: (c, body, what) => this.stepup(c, body, what),
					addEmail: (c, identity) => this.addEmail(c, identity)
				},
				controlOrigin(config),
				config.rpName,
				this.passwords && { mailFrom: this.passwords.mailFrom, mailTo: this.passwords.mailTo }
			);
		}
		this.mateLaunches = new MateLaunches(store, hosted, entitlements);
		if (teams) {
			this.teamRoutes = new TeamRoutes<Ctx>(teams, store, entitlements, {
				page: (c, title, body, opts) => this.page(c, title, body, opts),
				redirect: (c, location) => this.redirect(c, location),
				message: (c, status, title, text) => this.message(c, status, title, text)
			});
			this.fleetRoutes = new FleetRoutes<Ctx>(
				teams,
				store,
				entitlements,
				{
					page: (c, title, body, opts) => this.page(c, title, body, opts),
					redirect: (c, location) => this.redirect(c, location),
					message: (c, status, title, text) => this.message(c, status, title, text),
					json: (c, status, body) => this.json(c, status, body),
					sentJson: (c) => (c.req.headers['content-type'] ?? '').startsWith('application/json')
				},
				controlOrigin(config),
				config.rpName,
				!!events,
				mailer,
				// A ship's status, for a fleet's Firstmates: connected or not, and busy, never what it is doing.
				shipStatusOn(hub)
			);
			// A fleet's Permissions page: what was launched for it this month, and its event sources.
			this.fleetRoutes.hosted = hosted;
			this.fleetRoutes.events = events?.store;
			// Its must-have steps and which ships reach a team's knowledge.
			this.fleetRoutes.reviews = reviews ?? new Reviews(store.db, teams);
			this.fleetRoutes.knowledge = knowledge;
		}
		if (config.console === 'v1') {
			this.v1 = new V1Routes<Ctx>(
				store,
				hub,
				teams,
				this.fleetRoutes?.fleets,
				entitlements,
				{
					page: (c, title, body, opts) => this.page(c, title, body, opts),
					redirect: (c, location) => this.redirect(c, location),
					message: (c, status, title, text) => this.message(c, status, title, text),
					openForm: (c, device, link) => this.openForm(c, device, link),
					stepupMode: (c) => this.stepupMode(c),
					stepup: (c, body, what, opts) => this.stepup(c, body, what, opts),
					passkeysNote: () => this.passkeysOptionalNote()
				},
				controlOrigin(config),
				config.rpName,
				mailer
			);
		}
		if (events) {
			this.eventRoutes = new EventRoutes<Ctx>(events, store, entitlements, {
				page: (c, title, body, opts) => this.page(c, title, body, opts),
				redirect: (c, location) => this.redirect(c, location),
				message: (c, status, title, text) => this.message(c, status, title, text)
			});
		}
		this.cspDirectives = [
			"default-src 'none'",
			"script-src 'self'",
			"style-src 'self'",
			"font-src 'self'",
			"img-src 'self' data:",
			"media-src 'self'",
			// Fleetyard v1's Account page looks for Wheelhouse on the visitor's own computer (v1.ts).
			`connect-src 'self'${config.console === 'v1' ? ` ${LOCAL_WHEELHOUSE}` : ''}`,
			"manifest-src 'self'",
			"worker-src 'self'",
			// Open's redirect to a machine's own origin is part of the form's navigation (protocol.md §12.6).
			`form-action 'self' ${relayWildcard(config)}${machineOrigins ? ` ${machineOrigins.source}` : ''}`,
			"frame-ancestors 'none'",
			"base-uri 'none'"
		];
		this.csp = this.cspDirectives.join('; ');
		const shell = crypto.createHash('sha256').update(offlinePage(config.rpName));
		for (const dir of [STATIC_DIR, managedSite?.staticDirectory]) {
			if (!dir) continue;
			for (const name of fs.readdirSync(dir).sort()) shell.update(name).update(fs.readFileSync(path.join(dir, name)));
		}
		this.serviceWorker = fs
			.readFileSync(path.join(STATIC_DIR, 'sw.js'), 'utf8')
			.replace('__SHELL_VERSION__', shell.digest('hex').slice(0, 16));
	}

	/** The fleets' comms, for each fleet's own page and its live socket (docs/design.md, "Fleet comms"). */
	useComms(comms: Comms): void {
		if (!this.fleetRoutes) return;
		this.fleetRoutes.comms = comms;
		if (this.v1) this.v1.comms = comms;
		const fleets = this.fleetRoutes.fleets;
		this.commsLive = new CommsLive(comms, (slug, userId) => fleets.of(slug, userId));
	}

	/** The fleets' notifications, for each fleet's Settings: its event sources, rules and routing preview (docs/notifications.md). */
	useNotify(notify: Notifications, events?: EventsKit): void {
		this.v1?.useNotify(notify, events);
	}

	/** Closes every open comms socket, as the gateway stops. */
	closeLive(): void {
		this.commsLive?.close();
	}

	/**
	 * A browser's WebSocket to a fleet's comms (src/comms/live.ts): from this origin only, signed in, and
	 * with fleets open to them. False when the path isn't one Control answers.
	 */
	async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, p: string): Promise<boolean> {
		const m = LIVE_PATH.exec(p);
		if (!m || !this.commsLive) return false;
		const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		// A socket isn't held to the same-origin policy, so another site's page could open one with the cookie.
		if (req.headers.origin !== controlOrigin(this.config)) {
			refuse('403 Forbidden');
			return true;
		}
		const token = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
		const live = token ? await this.store.getLiveSession(token) : undefined;
		if (!live) {
			refuse('401 Unauthorized');
			return true;
		}
		if (soonArea(this.heldBack(live.user), `/fleets/${m[1]}`) || (this.v1 && !(await this.v1.on(live.user.id, 'comms')))) {
			refuse('403 Forbidden');
			return true;
		}
		const { session, user } = live;
		const alive = async () => {
			const [s, u] = await Promise.all([this.store.getSession(session.id), this.store.getUser(user.id)]);
			return !!s && this.store.sessionAlive(s) && !!u && !u.disabled_at;
		};
		const cookie = live.token ? this.sessionCookie(live.token, session.expires_at - Date.now()) : undefined;
		await this.commsLive.upgrade(req, socket, head, m[1]!, { userId: user.id, alive }, cookie);
		return true;
	}

	/** The fleets someone is in, making one and its people; with teams on this gateway. */
	get fleets() {
		return this.fleetRoutes?.fleets;
	}

	// ---- plumbing ----

	private headers(extra: Record<string, string> = {}, allowFrame = false) {
		return {
			'content-security-policy': this.csp,
			...(allowFrame && this.config.devFrameAncestors ? {} : { 'x-frame-options': 'DENY' }),
			'x-content-type-options': 'nosniff',
			'referrer-policy': 'same-origin',
			'cross-origin-opener-policy': 'same-origin',
			'permissions-policy': 'camera=(), microphone=(), geolocation=()',
			'cache-control': 'no-store',
			...extra
		};
	}

	/**
	 * A page; `frameSrc` lets it frame that one origin besides (the public pages' video player).
	 * `public` marks one of the family's public pages (the homepage, the product pages, the tour, the
	 * tutorials and request-access), which a local preview inside Wheelhouse may frame
	 * (config.devFrameAncestors); every other page keeps frame-ancestors 'none' and
	 * X-Frame-Options: DENY regardless of that setting, except in the demo (config.demo, a loopback
	 * preview only), whose signed-in pages are what a reviewer looks at inside Wheelhouse.
	 * `formAction` adds that one origin to form-action, for a page whose form ends in a redirect there.
	 */
	private send(c: Ctx, status: number, page: string, opts: { frameSrc?: string; public?: boolean; formAction?: string } = {}) {
		const extra: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' };
		const ancestors = opts.public || this.config.demo ? this.frameAncestors(c) : undefined;
		const formAction = opts.formAction && FORM_ORIGIN.test(opts.formAction) ? opts.formAction : undefined;
		if (opts.frameSrc || ancestors || formAction) {
			const directives = this.cspDirectives.map((d) =>
				ancestors && d.startsWith('frame-ancestors ') ? `frame-ancestors ${ancestors.join(' ')}` : formAction && d.startsWith('form-action ') ? `${d} ${formAction}` : d
			);
			extra['content-security-policy'] = [...directives, ...(opts.frameSrc ? [`frame-src ${opts.frameSrc}`] : [])].join('; ');
		}
		c.res.writeHead(status, this.headers(extra, !!ancestors));
		c.res.end(page);
	}

	/**
	 * Who may frame a page of a local preview (config.devFrameAncestors): the origins it was given,
	 * and for a request a Wheelhouse relayed, that Wheelhouse's own origin (protocol.md §6.3). A
	 * deployed gateway has none, so its pages are never framed.
	 */
	private frameAncestors(c: Ctx): string[] | undefined {
		const allowed = this.config.devFrameAncestors;
		if (!allowed) return undefined;
		const relayed = c.req.headers['x-wheelhouse-remote'] === '1' ? c.req.headers['x-wheelhouse-remote-origin'] : undefined;
		return isOrigin(relayed) && !allowed.includes(relayed) ? [...allowed, relayed] : allowed;
	}

	private redirect(c: Ctx, location: string, cookie?: string | string[]) {
		const h: Record<string, string | string[]> = this.headers({ location });
		if (cookie) h['set-cookie'] = this.cookies(c, cookie);
		c.res.writeHead(303, h);
		c.res.end();
	}

	private json(c: Ctx, status: number, body: unknown, cookie?: string | string[]) {
		const h: Record<string, string | string[]> = this.headers({ 'content-type': 'application/json' });
		if (cookie) h['set-cookie'] = this.cookies(c, cookie);
		c.res.writeHead(status, h);
		c.res.end(JSON.stringify(body));
	}

	/** `cookie` after any already set on this response (the rotated session cookie), unless it replaces that one. */
	private cookies(c: Ctx, cookie: string | string[]): string[] {
		const mine = [cookie].flat();
		const set = c.res.getHeader('set-cookie');
		const before = (Array.isArray(set) ? set : set === undefined ? [] : [String(set)]).filter(
			(line) => !mine.some((m) => m.split('=', 1)[0] === line.split('=', 1)[0])
		);
		return [...before, ...mine];
	}

	private page(c: Ctx, title: string, body: Html, opts: { status?: number; active?: string; narrow?: boolean; formAction?: string; side?: Html; crumbs?: Crumb[] } = {}) {
		const soon = c.auth && this.heldBack(c.auth.user);
		const user = c.auth && {
			name: c.auth.user.name,
			isAdmin: c.auth.user.is_admin,
			events: !!this.eventRoutes,
			soon,
			// Fleets are made of teams: while teams are held back, so is the switcher.
			fleets: soon?.has('teams') ? undefined : c.fleets,
			fleet: /^\/fleets\/([^/]+)/.exec(c.url.pathname)?.[1],
			v1: c.v1
		};
		this.send(c, opts.status ?? 200, layout({ title, user, body, active: opts.active, narrow: opts.narrow, side: opts.side, crumbs: opts.crumbs, brandName: this.config.rpName }), {
			formAction: opts.formAction
		});
	}

	/** The areas held back as coming soon for this user (WHC_COMING_SOON): none for the gateway's admins. */
	private heldBack(user: User): ReadonlySet<SoonArea> {
		return user.is_admin ? new Set() : this.config.comingSoon;
	}

	private message(c: Ctx, status: number, title: string, text: string | Html) {
		this.page(c, title, html`<section class="card"><h1>${title}</h1><p>${text}</p><p><a href="/">Back</a></p></section>`, {
			status,
			narrow: true
		});
	}

	private sessionCookie(token: string, maxAgeMs = CONTROL_ABSOLUTE) {
		return `${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.max(1, Math.floor(maxAgeMs / 1000))}`;
	}

	private fleetCookie(slug: string) {
		return `${FLEET_COOKIE}=${slug}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${365 * 24 * 60 * 60}`;
	}

	private clearCookie() {
		return `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
	}

	/** Lax, so it comes back on GitHub's redirect to the callback, which is a top-level GET. */
	private githubCookie(token: string) {
		return `${GITHUB_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${15 * 60}`;
	}

	private clearGithubCookie() {
		return `${GITHUB_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
	}

	/** Lax too, for the provider's redirect back. */
	private oidcCookie(token: string) {
		return `${OIDC_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${15 * 60}`;
	}

	private clearOidcCookie() {
		return `${OIDC_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
	}

	private passwordCookie(token: string) {
		return `${PASSWORD_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${15 * 60}`;
	}

	private clearPasswordCookie() {
		return `${PASSWORD_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
	}

	/** design.md "CSRF": exact Origin, or none and a same-origin Sec-Fetch-Site. */
	private sameOrigin(req: IncomingMessage): boolean {
		const origin = req.headers.origin;
		if (origin !== undefined) return origin === controlOrigin(this.config);
		if ((req as IncomingMessage & { mtlsDeviceId?: string }).mtlsDeviceId) return true;
		return req.headers['sec-fetch-site'] === 'same-origin';
	}

	private async body(req: IncomingMessage): Promise<Record<string, unknown>> {
		const chunks: Buffer[] = [];
		let n = 0;
		for await (const chunk of req) {
			n += (chunk as Buffer).length;
			if (n > 256 * 1024) throw new Error('too large');
			chunks.push(chunk as Buffer);
		}
		const text = Buffer.concat(chunks).toString('utf8');
		if ((req.headers['content-type'] ?? '').startsWith('application/json')) {
			const v = JSON.parse(text || '{}');
			return v && typeof v === 'object' ? v : {};
		}
		return Object.fromEntries(new URLSearchParams(text));
	}

	private serveStatic(c: Ctx): boolean {
		const name = c.url.pathname.slice('/static/'.length);
		if (!/^[a-z0-9-]+\.(css|js|svg|png|woff2)$/.test(name) || name === 'sw.js') return false;
		const override = this.managedSite && path.join(this.managedSite.staticDirectory, name);
		const file = override && fs.existsSync(override) ? override : path.join(STATIC_DIR, name);
		if (!fs.existsSync(file)) return false;
		const body = fs.readFileSync(file);
		const etag = `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`;
		const headers = {
			'content-type': STATIC_TYPES[path.extname(name)]!,
			// Scripts and styles are checked every time, so a page never runs an older deploy's script;
			// the ETag makes that check cheap. Fonts and icons can wait a few minutes.
			'cache-control': /\.(js|css)$/.test(name) ? 'no-cache' : 'public, max-age=300',
			etag,
			'x-content-type-options': 'nosniff'
		};
		if (c.req.headers['if-none-match'] === etag) {
			c.res.writeHead(304, headers);
			c.res.end();
			return true;
		}
		c.res.writeHead(200, headers);
		c.res.end(body);
		return true;
	}

	/**
	 * The homepage's media. Videos are asked for in byte ranges (Safari asks for nothing else), so
	 * one range is honoured; files stream from disk.
	 */
	private serveSite(c: Ctx): boolean {
		const name = c.url.pathname.slice('/site/'.length);
		if (!this.managedSite || !/^[a-z0-9-]+\.(webp|jpg|mp4|vtt)$/.test(name)) return false;
		const file = path.join(this.managedSite.mediaDirectory, name);
		let size: number;
		let mtime: number;
		try {
			({ size, mtimeMs: mtime } = fs.statSync(file));
		} catch {
			return false;
		}
		const etag = `"${size.toString(36)}-${Math.floor(mtime).toString(36)}"`;
		const headers: Record<string, string> = {
			'content-type': SITE_TYPES[path.extname(name)]!,
			'cache-control': 'public, max-age=86400',
			'accept-ranges': 'bytes',
			etag,
			'x-content-type-options': 'nosniff'
		};
		if (c.req.headers['if-none-match'] === etag) {
			c.res.writeHead(304, headers);
			c.res.end();
			return true;
		}
		let start = 0;
		let end = size - 1;
		const range = /^bytes=(\d*)-(\d*)$/.exec(String(c.req.headers.range ?? ''));
		if (c.req.headers.range) {
			if (!range || (!range[1] && !range[2])) {
				c.res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` });
				c.res.end();
				return true;
			}
			if (range[1]) {
				start = Number(range[1]);
				if (range[2]) end = Math.min(Number(range[2]), size - 1);
			} else start = Math.max(0, size - Number(range[2]));
			if (start > end || start >= size) {
				c.res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` });
				c.res.end();
				return true;
			}
			c.res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) });
		} else c.res.writeHead(200, { ...headers, 'content-length': String(size) });
		fs.createReadStream(file, { start, end }).on('error', () => c.res.destroy()).pipe(c.res);
		return true;
	}

	/** The installed app's files: the manifest, the service worker and its offline page. Public, no cookies read. */
	private serveApp(c: Ctx): boolean {
		const p = c.url.pathname;
		if (p === '/manifest.webmanifest') {
			c.res.writeHead(200, {
				'content-type': 'application/manifest+json',
				'cache-control': 'public, max-age=300',
				'x-content-type-options': 'nosniff'
			});
			c.res.end(JSON.stringify(manifest(this.config.rpName)));
			return true;
		}
		if (p === '/sw.js') {
			// At the root so its scope is the whole control plane. no-cache: updates are seen at once.
			c.res.writeHead(200, {
				'content-type': STATIC_TYPES['.js']!,
				'cache-control': 'no-cache',
				'x-content-type-options': 'nosniff'
			});
			c.res.end(this.serviceWorker);
			return true;
		}
		if (p === '/offline') {
			this.send(c, 200, offlinePage(this.config.rpName));
			return true;
		}
		return false;
	}

	// ---- dispatch ----

	async handle(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
		const url = new URL(req.url ?? '/', controlOrigin(this.config));
		const c: Ctx = { req, res, url, ip };
		const p = url.pathname;
		const method = req.method ?? 'GET';

		if (method === 'GET' && p.startsWith('/static/') && this.serveStatic(c)) return;
		if (method === 'GET' && p.startsWith('/site/') && this.serveSite(c)) return;
		if (method === 'GET' && (p.startsWith('/site/') || p.startsWith('/static/'))) return this.message(c, 404, 'Not found', 'This file is unavailable.');
		if (method === 'GET' && this.serveApp(c)) return;

		const cookies = parseCookies(req.headers.cookie);
		const token = cookies.get(SESSION_COOKIE);
		if (token) {
			const live = await this.store.getLiveSession(token);
			if (live) c.auth = { session: live.session, user: live.user };
			// A session in use gets a new token now and then (design.md, "Sessions").
			if (live?.token) c.res.setHeader('set-cookie', [this.sessionCookie(live.token, live.session.expires_at - Date.now())]);
		}
		const githubToken = cookies.get(GITHUB_COOKIE);
		if (!c.auth && githubToken) {
			const row = await this.store.getGithubSignin(githubToken);
			if (row?.github_id && row.github_login) c.pending = { ...row, kind: 'github' } as Pending;
		}
		const oidcToken = cookies.get(OIDC_COOKIE);
		if (!c.auth && !c.pending && oidcToken) {
			const row = await this.store.getOidcSignin(oidcToken);
			if (row?.oidc_issuer && row.oidc_subject) c.pending = { ...row, kind: 'oidc' } as Pending;
		}
		const passwordToken = cookies.get(PASSWORD_COOKIE);
		if (!c.auth && !c.pending && passwordToken && (this.passwords || this.emailLinks)) {
			const row = await this.store.getPasswordSignin(passwordToken);
			if (row) c.pending = { ...row, kind: 'password' };
		}

		// Fleetyard v1: every page a signed-in person sees, the invite and sign-in pages too, has v1's menu, never the classic one.
		if (this.v1 && c.auth && !p.startsWith('/v1/')) c.v1 = await this.v1.menu(c.auth.user.id);

		if (method === 'POST' && !this.sameOrigin(req)) return this.message(c, 403, 'Refused', 'Cross-origin request refused.');

		let body: Record<string, unknown> = {};
		if (method === 'POST') {
			try {
				body = await this.body(req);
			} catch {
				return this.message(c, 400, 'Bad request', 'The request could not be read.');
			}
		}

		// Open to everyone: the homepage, the family's pages, the tutorials, contacting us, the tour, the sign-in page, GitHub's
		// (or an OpenID Connect provider's) way back to it, and email sign-in. Nothing else is, until one says who you are (design.md, "Sign-in").
		if (method === 'GET' && p === '/') {
			if (c.auth) return this.redirect(c, await this.landing(c, cookies.get(FLEET_COOKIE)));
			if (c.pending) return this.redirect(c, '/signup');
			// A page that needs signing in sends you here with where to come back to.
			if (!this.managedSite || url.searchParams.has('next')) return this.signInPage(c, safeNext(url.searchParams.get('next') ?? '/'));
		}
		const sitePage = method === 'GET' && this.managedSite?.page(url, this.publicOpts());
		if (sitePage) return this.send(c, 200, sitePage.html, { frameSrc: sitePage.frameSrc, public: true });
		if (p === '/request-access' && !this.managedSite) return this.message(c, 404, 'Not found', 'Contact your gateway operator for an invite.');
		if (method === 'POST' && p === '/request-access' && this.managedSite) return this.requestAccess(c, body, this.managedSite);
		if (method === 'GET' && p === '/auth/github') return this.githubStart(c, safeNext(url.searchParams.get('next') ?? '/'), cookies.get(GITHUB_COOKIE), url.searchParams.get('for') === 'machines');
		if (method === 'GET' && p === '/auth/github/callback') return this.githubCallback(c, cookies.get(GITHUB_COOKIE));
		const sso = /^\/auth\/(google|oidc)(\/callback)?$/.exec(p);
		if (method === 'GET' && sso) {
			const id = sso[1] as SsoProvider['id'];
			return sso[2] ? this.oidcCallback(c, id, cookies.get(OIDC_COOKIE)) : this.oidcStart(c, id, safeNext(url.searchParams.get('next') ?? '/'));
		}
		if (p === '/auth/password' || p.startsWith('/auth/password/')) {
			if (this.passwords && (await this.passwords.handle(c, method, p, body))) return;
			return this.message(c, 404, 'Not found', 'This gateway has no email sign-in.');
		}
		if (p === '/auth/email-link' || p.startsWith('/auth/email-link/')) {
			if (this.emailLinks && (await this.emailLinks.handle(c, method, p, body))) return;
			return this.message(c, 404, 'Not found', 'This gateway has no email link sign-in.');
		}
		if (method === 'GET' && p === '/dev/mail' && this.config.mail?.kind === 'log') return this.devMail(c);
		if (method === 'POST' && p === '/auth/prompt-failed') return this.promptFailed(c, body);
		if (this.demo && method === 'GET' && p === '/demo') return this.demoPage(c, safeNext(url.searchParams.get('next') ?? '/'));
		if (this.demo && method === 'POST' && p === '/demo/signin') return this.demoSignIn(c, body);

		// Signed in (with GitHub, an OpenID Connect provider or email), with or without an account here yet: make one, or link one from before.
		if (c.auth || c.pending) {
			if (method === 'POST' && p === '/auth/options') return this.authOptions(c, body);
			if (method === 'POST' && p === '/auth/verify') return this.authVerify(c, body);
			const m = /^\/invite\/([A-Za-z0-9_-]{20,64})(\/options|\/verify|\/without-passkey)?$/.exec(p);
			if (m) {
				if (method === 'GET' && !m[2]) return this.invitePage(c, m[1]!);
				if (method === 'POST' && m[2] === '/options') return this.inviteOptions(c, m[1]!, body);
				if (method === 'POST' && m[2] === '/verify') return this.inviteVerify(c, m[1]!, body);
				if (method === 'POST' && m[2] === '/without-passkey' && this.passkeysOptional) return this.inviteWithoutPasskey(c, m[1]!, body);
			}
		}
		if (c.pending && !c.auth) {
			if (method === 'GET' && p === '/signup') return this.signupPage(c);
			if (method === 'POST' && p === '/signup/options') return this.signupOptions(c, body);
			if (method === 'POST' && p === '/signup/verify') return this.signupVerify(c, body);
			if (this.demo && method === 'POST' && p === '/signup/demo') return this.signupWithoutPasskey(c, body, 'demo');
			if (this.passkeysOptional && method === 'POST' && p === '/signup/without-passkey') return this.signupWithoutPasskey(c, body, 'optional');
			if (method === 'POST' && p === '/signout') return this.cancelSignup(c);
		}

		if (!c.auth) {
			if (method === 'GET') return this.redirect(c, c.pending ? '/signup' : `/?next=${encodeURIComponent(safeNext(p + url.search))}`);
			return this.json(c, 401, { error: "You're signed out, or this page is out of date. Reload it and sign in again." });
		}

		const nativeIdentity = req as IncomingMessage & { mtlsDeviceId?: string; mtlsRole?: MtlsClientRole };
		if (nativeIdentity.mtlsDeviceId) {
			const mtlsDevice = await this.store.getDevice(nativeIdentity.mtlsDeviceId);
			if (nativeIdentity.mtlsRole !== 'wheelhouse-client' || !mtlsDevice || mtlsDevice.revoked_at || mtlsDevice.user_id !== c.auth.user.id) return this.json(c, 403, { error: 'This native certificate does not belong to the signed-in account.' });
		}
		if (this.fleetRoutes && !this.v1 && !p.startsWith('/v1/') && !p.endsWith('.json')) c.fleets = await this.fleetRoutes.fleets.visible(c.auth.user.id);
		let m: RegExpExecArray | null;
		if (method === 'POST' && p === '/v1/mtls/enroll') return this.mtlsEnroll(c, body);
		if (method === 'POST' && p === '/v1/mtls/revoke') return this.mtlsRevoke(c, body);
		m = /^\/v1\/e2e\/devices\/([0-9a-f-]{36})\/key$/.exec(p);
		if (m && method === 'GET') {
			const device = await this.store.getDevice(m[1]!);
			if (!device || device.user_id !== c.auth.user.id || device.revoked_at) return this.json(c, 404, { error: 'Device not found.' });
			const { remotes, 'remotes.sealed': sealed } = await this.entitlements.personal(c.auth.user.id);
			if (!remotes.on || !sealed.on) return this.json(c, 403, { error: 'Sealed remotes are disabled for this fleet.' });
			const link = this.hub.link(device.id);
			if (!link || link.protocol < 3 || !link.encryptionKey) return this.json(c, 503, { error: 'The device is offline or does not support E2E protocol v3.' });
			return this.json(c, 200, { protocol: 3, deviceId: device.id, devicePublicKey: device.public_key, binding: link.encryptionKey });
		}
		// Fleetyard v1: Account, Fleets and Admin, and every other page to Account (v1-routes.ts).
		if (this.v1 && !p.startsWith('/v1/') && (await this.v1.handle(c, method, p, body))) return;
		// Held back as coming soon: the area's page says so, and nothing in it works (WHC_COMING_SOON).
		const soon = soonArea(this.heldBack(c.auth.user), p);
		if (soon) {
			if (method !== 'GET') return this.message(c, 403, 'Coming soon', 'This isn’t open yet.');
			return this.page(c, 'Coming soon', soonPage(soon, this.config.rpName), { active: soon });
		}
		// Fleets first: someone in no fleet yet starts by making or joining one, unless fleets are held back.
		if (method === 'GET' && p === '/start' && this.fleetRoutes && !this.heldBack(c.auth.user).has('teams') && (await this.fleetRoutes.start(c))) return;
		if (method === 'GET' && p === '/start') return this.page(c, 'Get started', startPage({ name: c.auth.user.name, off: await this.cloudOff(c, 'first'), brandName: this.config.rpName }), { active: 'add' });
		// Moved to Wheelhouse (docs/design.md, "Fleets from Wheelhouse"): launching a cloud machine or a second mate,
		// and the mates. Its approval with a passkey (/mates/launch/<id>), each machine's own page and every
		// action on one stay, so every machine there is keeps working.
		if (method === 'GET' && p === '/moved') {
			const from = url.searchParams.get('from') ?? undefined;
			return this.page(c, 'In Wheelhouse now', movedPage(MOVED.some((m) => m.key === from) ? from : undefined), { active: 'wheelhouse' });
		}
		if (method === 'GET' && (p === '/launch' || p === '/machines/new')) return this.redirect(c, '/moved?from=cloud');
		if (method === 'GET' && (p === '/mates' || p === '/mates/new')) return this.redirect(c, '/moved?from=mates');
		if (method === 'GET' && p === '/local') return this.page(c, 'Your own computer', localPage(controlOrigin(this.config), this.config.rpName), { active: 'add' });
		if (method === 'GET' && p === '/machines') return this.machinesPage(c);
		if (method === 'GET' && p === '/machines/status.json') return this.machinesStatus(c);

		// The older form: launching now always asks for the agent too.
		if (method === 'GET' && p === '/hosted/new') return this.redirect(c, '/moved?from=cloud');
		if (method === 'POST' && p === '/hosted') return this.hostedCreate(c, body);
		if (method === 'GET' && p === '/hosted/status.json') return this.hostedStatus(c);
		m = /^\/hosted\/([0-9a-f-]{36})$/.exec(p);
		if (m && method === 'GET') return this.hostedShow(c, m[1]!);
		m = /^\/hosted\/([0-9a-f-]{36})\/(start|wake|stop|keep|plan|resize|delete)$/.exec(p);
		if (m && method === 'POST') return this.hostedAction(c, m[1]!, m[2]!, body);

		if (method === 'POST' && p === '/mates') return this.mateCreate(c, body);
		m = /^\/mates\/([0-9a-f-]{36})\/retire$/.exec(p);
		if (m && method === 'POST') return this.mateRetire(c, m[1]!);
		m = /^\/mates\/([0-9a-f-]{36})\/hand$/.exec(p);
		if (m && method === 'GET') return this.mateHand(c, m[1]!);
		m = /^\/mates\/launch\/([0-9a-f-]{36})(?:\/(options|verify))?$/.exec(p);
		if (m && method === 'GET' && !m[2]) return this.mateLaunchShow(c, m[1]!);
		if (m && method === 'POST' && m[2]) return this.mateLaunchSign(c, m[1]!, m[2] as 'options' | 'verify', body);

		if (method === 'GET' && p === '/billing') return this.page(c, 'Billing', billingPage((await this.fleet(c.auth.user.id)).views, await this.personalSpend(c.auth.user.id)), { active: 'billing' });
		m = /^\/machines\/([0-9a-f-]{36})\/(open|end|rename|remove)$/.exec(p);
		if (m && method === 'POST') return this.machineAction(c, m[1]!, m[2]!, body);
		m = /^\/machines\/([0-9a-f-]{36})\/(open|pins)\/(options|verify)$/.exec(p);
		if (m && method === 'POST') return this.machineSigned(c, m[1]!, m[2] as 'open' | 'pins', m[3] as 'options' | 'verify', body);
		m = /^\/app\/([a-z2-7]{20})$/.exec(p);
		if (m && method === 'GET') return this.appFrame(c, m[1]!);
		m = /^\/app\/m\/([a-z2-7]{20})$/.exec(p);
		if (m && method === 'GET') return this.appOriginFrame(c, m[1]!, safeNext(url.searchParams.get('next') ?? '/'));
		m = /^\/resume\/([a-z2-7]{20})$/.exec(p);
		if (m && method === 'GET') return this.resume(c, m[1]!, safeNext(url.searchParams.get('next') ?? '/'));

		if (method === 'GET' && p === '/pair') return this.pairPage(c, url.searchParams.get('error'), url.searchParams.get('fleet'), url.searchParams.get('code'), url.searchParams.has('cancelled'));
		if (method === 'POST' && p === '/pair/key/options') return this.pairingKeyOptions(c);
		if (method === 'POST' && p === '/pair/key/verify') return this.pairingKeyVerify(c, body);
		m = /^\/pair\/key\/([0-9a-f-]{36})(\/cancel)?$/.exec(p);
		if (m && method === 'GET' && !m[2]) return this.pairingKeyStatus(c, m[1]!);
		if (m && method === 'POST' && m[2]) return this.pairingKeyCancel(c, m[1]!);
		if (method === 'POST' && p === '/pair') return this.pairLookup(c, body);
		m = /^\/pair\/([0-9a-f-]{36})(\/approve|\/deny|\/options)?$/.exec(p);
		if (m) {
			if (method === 'GET' && !m[2]) return this.pairApprovalPage(c, m[1]!, url.searchParams.get('fleet'));
			if (method === 'POST' && m[2] === '/options') return this.pairPinOptions(c, m[1]!);
			if (method === 'POST' && m[2] === '/approve') return this.pairApprove(c, m[1]!, body);
			if (method === 'POST' && m[2] === '/deny') return this.pairDeny(c, m[1]!, body);
		}

		if (method === 'GET' && p === '/activity') return this.activityPage(c);
		// Opening a fleet's comms makes it the one signing in comes back to.
		const opened = method === 'GET' && /^\/fleets\/([a-z0-9][a-z0-9._-]{0,62})\/?$/.exec(p)?.[1];
		if (opened && c.fleets?.some((f) => f.slug === opened)) c.res.setHeader('set-cookie', this.cookies(c, this.fleetCookie(opened)));
		if (this.fleetRoutes && (await this.fleetRoutes.handle(c, method, p, body))) return;
		if (this.teamRoutes && (await this.teamRoutes.handle(c, method, p, body))) return;
		if (this.eventRoutes && (await this.eventRoutes.handle(c, method, p, body))) return;

		if (method === 'GET' && p === '/account') return this.accountPage(c);
		if (method === 'POST' && p === '/account/passkeys/new') return this.newPasskeyPage(c, body);
		if (method === 'POST' && p === '/account/passkeys/options') return this.addPasskeyOptions(c);
		if (method === 'POST' && p === '/account/passkeys/verify') return this.addPasskeyVerify(c, body);
		m = /^\/account\/passkeys\/([A-Za-z0-9_-]{1,512})\/(rename|remove)$/.exec(p);
		if (m && method === 'POST') return this.passkeyAction(c, m[1]!, m[2]!, body);
		m = /^\/account\/mate-keys\/([0-9a-f-]{36})$/.exec(p);
		if (m && method === 'GET') return this.mateKeyPage(c, m[1]!, url.searchParams.get('machine') ?? undefined);
		m = /^\/account\/mate-keys\/([0-9a-f-]{36})\/machines\/([0-9a-f-]{36})\/(approve|remove)\/(options|verify)$/.exec(p);
		if (m && method === 'POST') return this.mateKeySign(c, m[1]!, m[2]!, m[3] as 'approve' | 'remove', m[4] as 'options' | 'verify', body);
		if (method === 'POST' && p === '/signout') return this.signOut(c, false, body.next);
		if (method === 'POST' && p === '/signout-all') return this.signOut(c, true);

		if (p.startsWith('/admin')) {
			if (!c.auth.user.is_admin) return this.message(c, 403, 'Admins only', 'You need to be an admin to see this.');
			if (method === 'GET' && p === '/admin') return this.adminPage(c, this.createdInvites.take(url.searchParams.get('created'), c.auth.session.id));
			if (method === 'GET' && p === '/admin/connected') return this.adminConnectedPage(c);
			if (method === 'POST' && p === '/admin/invites') return this.adminCreateInvite(c, body);
			m = /^\/admin\/requests\/([0-9a-f-]{36})\/(invite|dismiss)$/.exec(p);
			if (m && method === 'POST') return this.adminAccessRequest(c, m[1]!, m[2] as 'invite' | 'dismiss');
			m = /^\/admin\/invites\/([0-9a-f-]{36})\/revoke$/.exec(p);
			if (m && method === 'POST') return this.adminRevokeInvite(c, m[1]!);
			m = /^\/admin\/users\/([0-9a-f-]{36})\/(disable|enable)$/.exec(p);
			if (m && method === 'POST') return this.adminUser(c, m[1]!, m[2]!);
			if (method === 'POST' && p === '/admin/hosted') return this.adminCreateHosted(c, body);
			m = /^\/admin\/hosted\/([0-9a-f-]{36})\/(start|stop|delete)$/.exec(p);
			if (m && method === 'POST') return this.adminHostedAction(c, m[1]!, m[2]!, body);
			m = /^\/admin\/hosted\/([0-9a-f-]{36})\/trust$/.exec(p);
			if (m && method === 'POST') return this.adminHostedTrust(c, m[1]!, body);
		}

		this.message(c, 404, 'Not found', 'There is nothing here.');
	}

	// ---- sign-in and step-up ----

	// ---- the public pages (design.md, "The homepage") ----

	/** The public pages' Sign in button: straight to GitHub when that is the only way, else the sign-in page. */
	private publicOpts() {
		const only = this.github && !this.sso.length && !this.passwords && !this.emailLinks;
		return { origin: controlOrigin(this.config), signIn: only ? '/auth/github' : '/?next=%2F', ways: this.signInWays() };
	}

	/** Each way of signing in that is set up, in words ("GitHub, Google or your email"); undefined for none. */
	private signInWays(): string | undefined {
		const names = [this.github && 'GitHub', ...this.sso.map((s) => s.oidc.c.name), (this.passwords || this.emailLinks) && 'your email'].filter((n): n is string => !!n);
		return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0];
	}

	/**
	 * Keeps a request for an invite. The only write anyone can make without signing in: checked,
	 * capped per address with a ceiling overall (access.ts), and kept once per contact while it waits.
	 */
	private async requestAccess(c: Ctx, body: Record<string, unknown>, site: ManagedSite) {
		const form = accessForm(body);
		const again = (status: number, error: string) => this.send(c, status, site.accessPage({ ...this.publicOpts(), form, error }), { public: true });
		// The field people can't see: only a form-filling bot puts anything in it. It is told it worked.
		if (String(body.website ?? '')) return this.redirect(c, '/request-access?sent=1');
		const checked = checkRequest(form);
		if (typeof checked === 'string') return again(400, checked);
		const wait = this.access.wait(c.ip);
		if (wait) {
			c.res.setHeader('retry-after', String(wait));
			return again(429, `Too many requests for now. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}.`);
		}
		this.access.note(c.ip);
		await this.store.addAccessRequest({ ...checked, ip: c.ip });
		await this.store.audit('access.requested', { ip: c.ip, detail: { kind: checked.kind } });
		this.redirect(c, '/request-access?sent=1');
	}

	/**
	 * A local preview's demo people (WHC_DEMO=1, loopback only: config.ts): one click signs in as one,
	 * with no GitHub and no passkey. Only the demo's own accounts can be reached this way.
	 */
	private demoPage(c: Ctx, next: string) {
		const demo = this.demo!;
		this.page(
			c,
			'Demo sign-in',
			html`<section class="card" data-demo>
				<h1>Sign in as a <em>demo</em> person</h1>
				<p class="lede">A local preview of a fleet's comms at Larkspur Market, a made-up company: signing in opens on its fleet.</p>
				<div class="rows surface">
					${DEMO_PEOPLE.map(
						(p) => html`<form class="lrow" method="post" action="/demo/signin">
							<input type="hidden" name="login" value="${p.login}"><input type="hidden" name="next" value="${next}">
							<div><strong>${p.name}</strong> <span class="muted small">@${p.login}</span><div class="small muted">${p.about}</div></div>
							<button class="primary">Sign in</button>
						</form>`
					)}
				</div>
				<p class="section-label">Start with no fleet</p>
				<form method="post" action="/demo/signin" class="inline" data-demo-start>
					<input type="hidden" name="login" value="sam-rivera"><input type="hidden" name="next" value="/start">
					<button class="primary">Sign in as Sam Rivera, in no fleet yet</button>
				</form>
				<p class="section-label">Try joining a team</p>
				<form method="post" action="/demo/signin" class="inline" data-demo-join>
					<input type="hidden" name="login" value="hannah-lee"><input type="hidden" name="next" value="${new URL(demo.inviteLink).pathname}">
					<button>Sign in as Hannah Lee and open the Payments squad's invite</button>
				</form>
				<p class="small muted">Or send anyone signed in the link: <input class="copy mono" readonly value="${demo.inviteLink}" aria-label="Demo invite link"></p>
			</section>`,
			{ narrow: true }
		);
	}

	private async demoSignIn(c: Ctx, body: Record<string, unknown>) {
		const user = this.demo!.users.get(String(body.login ?? ''));
		if (!user) return this.message(c, 404, 'Not a demo person', 'Pick someone from the demo sign-in page.');
		if (c.auth) await this.store.endSession(c.auth.session.id);
		const { token } = await this.store.createSession(user.id, c.ip, String(c.req.headers['user-agent'] ?? ''), { passkey: false });
		await this.store.audit('account.signin', { userId: user.id, ip: c.ip, detail: { with: 'demo' } });
		this.redirect(c, safeNext(String(body.next ?? '/')), this.sessionCookie(token));
	}

	private signInPage(c: Ctx, next: string) {
		const query = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
		// Each way of signing in that is set up, GitHub first, then Google, the gateway's own provider and email.
		const buttons: Html[] = [];
		if (this.github) buttons.push(html`<a class="button wide" href="/auth/github${query}" data-github-signin>${icon('github', 18)} Sign in with GitHub</a>`);
		for (const { id, oidc } of this.sso) buttons.push(html`<a class="button wide" href="/auth/${id}${query}" data-${id}-signin>Sign in with ${oidc.c.name}</a>`);
		const ways = this.signInWays();
		this.page(
			c,
			'Sign in',
			html`<section class="card hero">
				<h1>Your machines, <em>from anywhere</em></h1>
				<p class="lede">${this.config.rpName} connects you to ${BRAND.app} on your machines. Sign in with ${ways ?? 'GitHub'} and ${this.passkeysOptional ? 'confirm access with your passkey or a recent sign-in' : 'use your passkey to approve access'}.</p>
				${buttons.length ? html`<div class="signin-ways" data-signin-ways>${buttons}</div>` : ''}
				${this.passwords || this.emailLinks ? html`${buttons.length ? html`<p class="section-label">Or with your email</p>` : ''}${this.emailForms(next, !buttons.length)}` : ''}
				${!ways
					? html`<p class="error">Signing in is not set up on this gateway: it needs GitHub (WHC_GITHUB_CLIENT_ID and WHC_GITHUB_CLIENT_SECRET), Google (WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET), an OpenID Connect provider (WHC_OIDC_ISSUER and WHC_OIDC_CLIENT_ID) or email (WHC_PASSWORD_SIGNIN=1, or password or magic-link in WHC_SIGNIN, with mail).</p>`
					: ''}
				<p class="muted small">${this.config.signup === 'open'
					? 'New here? Signing in makes your account.'
					: html`Open the invite link your administrator sent you.${this.managedSite ? html` You can also <a href="/request-access">request access</a>.` : ''}`}</p>
				${this.demo ? html`<p><a class="button" href="/demo?next=${encodeURIComponent(next)}" data-demo-signin>Sign in as a demo person</a></p>` : ''}
			</section>`,
			{ narrow: true }
		);
	}

	/**
	 * Email's ways of signing in on the sign-in page: the password form, with a link to ask for a
	 * sign-in link when that is on too, or the form that asks for one alone.
	 */
	private emailForms(next: string, primary: boolean): Html {
		if (!this.passwords) return EmailLinkRoutes.form(next, '', primary);
		const form = PasswordRoutes.form(next, '', primary);
		if (!this.emailLinks) return form;
		return html`${form}<p class="small muted"><a href="/auth/email-link${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}" data-email-link>Email me a sign-in link instead</a></p>`;
	}

	/** A local preview's outbox (WHC_MAIL=log, loopback only: config.ts): the mail it would have sent, newest first. */
	private devMail(c: Ctx) {
		const sent = (this.mailer as { sent?: { to: string; subject: string; text: string; at: number }[] }).sent ?? [];
		const linkify = (text: string) => text.split(/(https?:\/\/\S+)/).map((part, i) => (i % 2 ? html`<a href="${part}" data-mail-link>${part}</a>` : html`${part}`));
		this.page(
			c,
			'Outbox',
			html`<section class="card" data-dev-mail>
				<h1>Outbox <em>(not sent)</em></h1>
				<p class="small muted">A local preview sends no mail (WHC_MAIL=log): what it would have sent is here, newest first.</p>
				${sent.length
					? html`<div class="rows surface">${sent.map((m) => html`<article class="mail" data-mail-to="${m.to}">
							<p><strong>${m.subject}</strong><br><span class="small muted">To ${m.to} · ${ago(m.at)}</span></p>
							<pre class="mail-text">${linkify(m.text)}</pre>
						</article>`)}</div>`
					: html`<p>Nothing yet.</p>`}
			</section>`,
			{ narrow: true }
		);
	}

	/**
	 * Sends the browser to GitHub to sign in, remembering where to come back to. `machines` (from
	 * launching a hosted machine) also asks for what its token needs there (src/github.ts).
	 */
	private async githubStart(c: Ctx, next: string, current: string | undefined, machines = false) {
		if (!this.github) return this.message(c, 503, 'Sign-in not set up', 'This gateway has no GitHub OAuth App to sign in with yet.');
		const { token, state, verifier } = await this.store.startGithubSignin(next, current);
		this.redirect(c, this.github.authorizeUrl(state, pkceChallenge(verifier), machines), this.githubCookie(token));
	}

	/**
	 * GitHub sends the browser back here. A GitHub account linked to a user signs them in; any other
	 * is held for a few minutes while its owner makes an account (an invite, or the allow-list) or
	 * links one made before GitHub sign-in, with its passkey.
	 */
	private async githubCallback(c: Ctx, cookie: string | undefined) {
		const github = this.github;
		if (!github) return this.message(c, 503, 'Sign-in not set up', 'This gateway has no GitHub OAuth App to sign in with yet.');
		const again = html`<a href="/">Sign in again</a>.`;
		const row = cookie ? await this.store.getGithubSignin(cookie) : undefined;
		const state = c.url.searchParams.get('state') ?? '';
		// The state must be the one this browser was sent with, and is good once (no replays).
		if (!row || !state || !(await this.store.claimGithubState(row.id, state))) {
			// A second tab coming back from the sign-in another tab already finished: nothing to do but
			// go where that one went. Its code is never used.
			if (c.auth) return this.redirect(c, '/');
			if (c.pending) return this.redirect(c, c.pending.next.startsWith('/invite/') ? c.pending.next : '/signup');
			return this.message(c, 400, 'Sign-in expired', html`That sign-in took too long, was already used, or started in another browser. ${again}`);
		}
		const code = c.url.searchParams.get('code');
		if (!code) {
			await this.store.endGithubSignin(row.id);
			const why = (c.url.searchParams.get('error') ?? 'no code').replace(/[^a-z_]/g, '').slice(0, 40);
			return this.redirectWith(c, 'Not signed in', html`GitHub did not sign you in (${why}). ${again}`);
		}
		let token: string;
		let scopes: string[];
		let who: GithubIdentity;
		try {
			({ token, scopes } = await github.exchange(code, row.verifier));
			who = await github.user(token);
		} catch (err) {
			await this.store.endGithubSignin(row.id);
			if (!(err instanceof GithubError)) console.error('GitHub sign-in failed:', (err as Error).message);
			return this.redirectWith(c, 'Not signed in', html`${err instanceof GithubError ? err.message : 'GitHub could not be reached'}. ${again}`, 502);
		}
		const sealed = github.seal(token);
		const user = await this.store.getUserByGithubId(who.id);
		if (!user && c.auth) return this.githubLinkSignedIn(c, row.id, row.next, who, sealed, scopes);
		if (!user) {
			await this.store.holdGithubSignin(row.id, who, sealed, scopes);
			return this.redirect(c, row.next.startsWith('/invite/') ? row.next : '/signup');
		}
		await this.store.endGithubSignin(row.id);
		if (user.disabled_at) {
			await github.revoke(token);
			return this.redirectWith(c, 'Account disabled', 'This account has been disabled. Ask an admin.', 403);
		}
		await this.useGithubToken(user, who, sealed, scopes);
		const { token: session } = await this.store.createSession(user.id, c.ip, String(c.req.headers['user-agent'] ?? ''), { passkey: false });
		await this.store.audit('account.signin', { userId: user.id, ip: c.ip, detail: { with: 'github', login: who.login } });
		this.redirect(c, row.next, [this.sessionCookie(session), this.clearGithubCookie()]);
	}

	/**
	 * GitHub sent back someone signed in here (with single sign-on) whose GitHub account is nobody's
	 * yet: launching a hosted machine asks for one (hosted.md, "GitHub on the machine"). It is linked
	 * to their account only with a passkey from the last 15 minutes, as a launch has just asked for;
	 * otherwise its token is revoked and nothing changes.
	 */
	private async githubLinkSignedIn(c: Ctx, rowId: string, next: string, who: GithubIdentity, sealed: string, scopes: string[]) {
		const github = this.github!;
		const { user, session } = c.auth!;
		await this.store.endGithubSignin(rowId);
		const refuse = async (text: string) => {
			const token = github.open(sealed);
			if (token) await github.revoke(token);
			this.redirectWith(c, 'GitHub not linked', text, 409);
		};
		if (user.github_id) return refuse(`You sign in with another GitHub account (${user.github_login}). Sign in to GitHub as that one, then try again.`);
		if (!this.fresh(session)) return refuse('Linking a GitHub account to yours needs your passkey first. Do again what asked for GitHub: it asks for your passkey, then for GitHub.');
		if (!(await this.useGithubToken(user, who, sealed, scopes))) return refuse(GITHUB_TAKEN);
		await this.store.audit('account.github_linked', { userId: user.id, ip: c.ip, detail: { login: who.login } });
		this.redirect(c, next, this.clearGithubCookie());
	}

	/** A message page that also ends the GitHub (or, with `oidc`, OpenID Connect) sign-in under way. */
	private redirectWith(c: Ctx, title: string, text: string | Html, status = 400, oidc = false) {
		c.res.setHeader('set-cookie', this.cookies(c, oidc ? this.clearOidcCookie() : this.clearGithubCookie()));
		this.message(c, status, title, text);
	}

	private ssoProvider(id: string | undefined): SsoProvider | undefined {
		return this.sso.find((s) => s.id === id);
	}

	/** What the pages call the OpenID Connect provider that issued `issuer`'s identities. */
	private issuerName(issuer: string | null): string {
		return this.sso.find((s) => s.oidc.c.issuer === issuer)?.oidc.c.name ?? 'SSO';
	}

	/** Sends the browser to an OpenID Connect provider to sign in, remembering where to come back to. */
	private async oidcStart(c: Ctx, id: SsoProvider['id'], next: string) {
		const provider = this.ssoProvider(id);
		if (!provider) return this.message(c, 404, 'Not found', id === 'google' ? 'This gateway has no Google sign-in.' : 'This gateway has no single sign-on.');
		const { oidc } = provider;
		const { token, state, verifier, nonce } = await this.store.startOidcSignin(next, id);
		let to: string;
		try {
			to = await oidc.authorizeUrl(state, pkceChallenge(verifier), nonce);
		} catch (err) {
			if (!(err instanceof OidcError)) console.error('OpenID Connect sign-in failed:', (err as Error).message);
			return this.message(c, 502, 'Not signed in', html`${err instanceof OidcError ? err.message : `${oidc.c.name} could not be reached`}. <a href="/">Sign in again</a>.`);
		}
		this.redirect(c, to, this.oidcCookie(token));
	}

	/**
	 * The provider sends the browser back here, as GitHub does to githubCallback: an identity linked
	 * to a user signs them in; any other is held for a few minutes while its owner makes an account
	 * (an invite, WHC_SIGNUP_DOMAINS or open sign-up) or links one from before with its passkey.
	 */
	private async oidcCallback(c: Ctx, id: SsoProvider['id'], cookie: string | undefined) {
		const provider = this.ssoProvider(id);
		if (!provider) return this.message(c, 404, 'Not found', id === 'google' ? 'This gateway has no Google sign-in.' : 'This gateway has no single sign-on.');
		const { oidc } = provider;
		const again = html`<a href="/">Sign in again</a>.`;
		const row = cookie ? await this.store.getOidcSignin(cookie) : undefined;
		const state = c.url.searchParams.get('state') ?? '';
		// The state must be the one this browser was sent with, to this provider, and is good once (no replays).
		if (!row || row.provider !== id || !state || !(await this.store.claimOidcState(row.id, state))) {
			return this.message(c, 400, 'Sign-in expired', html`That sign-in took too long, was already used, or started in another browser. ${again}`);
		}
		const fail = async (text: Html, status = 400) => {
			await this.store.endOidcSignin(row.id);
			this.redirectWith(c, 'Not signed in', text, status, true);
		};
		const code = c.url.searchParams.get('code');
		if (!code) return fail(html`${oidc.c.name} did not sign you in (${(c.url.searchParams.get('error') ?? 'no code').replace(/[^a-z_]/g, '').slice(0, 40)}). ${again}`);
		let who: OidcIdentity;
		try {
			who = await oidc.signIn(code, row.verifier, row.nonce);
		} catch (err) {
			if (!(err instanceof OidcError)) console.error('OpenID Connect sign-in failed:', (err as Error).message);
			return fail(html`${err instanceof OidcError ? err.message : `${oidc.c.name} could not be reached`}. ${again}`, 502);
		}
		const user = await this.store.getUserByOidc(who.issuer, who.subject);
		if (!user && c.auth) {
			return fail(html`This ${oidc.c.name} account is not linked to yours. To link it, sign out, sign in with ${oidc.c.name}, then confirm with your passkey.`, 409);
		}
		if (!user) {
			await this.store.holdOidcSignin(row.id, who);
			return this.redirect(c, row.next.startsWith('/invite/') ? row.next : '/signup');
		}
		await this.store.endOidcSignin(row.id);
		if (user.disabled_at) return this.redirectWith(c, 'Account disabled', 'This account has been disabled. Ask an admin.', 403, true);
		await this.store.setEmails(user.id, who.emails, 'oidc');
		const { token: session } = await this.store.createSession(user.id, c.ip, String(c.req.headers['user-agent'] ?? ''), { passkey: false });
		await this.store.audit('account.signin', { userId: user.id, ip: c.ip, detail: { with: id } });
		this.redirect(c, row.next, [this.sessionCookie(session), this.clearOidcCookie()]);
	}

	/**
	 * An email, with its password or a mailed link, signed in a user who has an account here
	 * (password-routes.ts, email-link-routes.ts): a session, without a passkey.
	 */
	private async passwordSignIn(c: Ctx, user: User, next: string, via: 'password' | 'email-link') {
		if (c.auth) await this.store.endSession(c.auth.session.id);
		const { token } = await this.store.createSession(user.id, c.ip, String(c.req.headers['user-agent'] ?? ''), { passkey: false });
		await this.store.audit('account.signin', { userId: user.id, ip: c.ip, detail: { with: via } });
		this.redirect(c, next, [this.sessionCookie(token), this.clearPasswordCookie()]);
	}

	/** A confirmed email with no account here yet: held for this browser while its owner makes one (an invite, the sign-up rules) or links one from before. */
	private async holdPassword(c: Ctx, identity: PasswordIdentity, next: string) {
		const token = await this.store.startPasswordSignin(identity.id, next);
		this.redirect(c, next.startsWith('/invite/') ? next : '/signup', this.passwordCookie(token));
	}

	/** Someone signed in chose to switch to an email's account (password-routes.ts, useEmailSignin): this browser's session ends first. */
	private async switchOut(c: Ctx) {
		const { session, user } = c.auth!;
		await this.store.endSession(session.id);
		await this.relay.endSessions({ controlSessionId: session.id }, 'signed_out', c.ip);
		await this.store.audit('account.signout', { userId: user.id, ip: c.ip });
		c.auth = undefined;
	}

	/** Someone signed in chose to add an email to their account, and confirmed with their passkey (useEmailSignin). False when another account has it. */
	private async addEmail(c: Ctx, identity: PasswordIdentity) {
		const user = c.auth!.user;
		if (!(await this.store.linkPassword(user.id, identity.id))) return false;
		await this.store.setEmails(user.id, [identity.email], 'password');
		await this.store.audit('account.password_linked', { userId: user.id, ip: c.ip, detail: { email: identity.email } });
		return true;
	}

	/**
	 * Reads the verified emails with the token a user just signed in with, then keeps it for their
	 * hosted machines and hands it to the ones that are up, if a machine can use it (src/github.ts,
	 * MACHINE_SCOPES). The one it replaces is revoked: GitHub gives a new token each sign-in, and one
	 * live token is all a user's machines need (a stopped machine gets the new one when it wakes). A
	 * plain sign-in's token is revoked once read instead, and any token kept from before stays.
	 */
	private async useGithubToken(user: User, who: GithubIdentity, sealed: string, scopes: readonly string[]) {
		const github = this.github!;
		const keep = machineReady(scopes);
		const before = github.open(await this.store.githubToken(user.id));
		if (!(await this.store.linkGithub(user.id, who, keep ? sealed : undefined))) return false;
		const token = github.open(sealed);
		if (token) {
			const emails = await github.emails(token).catch((err) => void console.error('GitHub: reading verified emails:', (err as Error).message));
			if (emails) await this.store.setEmails(user.id, emails, 'github');
		}
		if (!keep) {
			if (token) void github.revoke(token);
			return true;
		}
		if (before && before !== token) void github.revoke(before);
		void this.hosted.githubChanged(user.id).catch((err) => console.error('hosted: GitHub credentials:', (err as Error).message));
		return true;
	}

	/**
	 * Links the sign-in held for this browser (c.pending), GitHub's, an OpenID Connect provider's or
	 * an email's, to a user who just used their passkey. False when that identity is another user's.
	 */
	private async linkPending(c: Ctx, user: User): Promise<boolean> {
		const pending = c.pending!;
		if (pending.kind === 'password') {
			if (!(await this.store.linkPassword(user.id, pending.identity_id))) return false;
			await this.store.setEmails(user.id, [pending.email], 'password');
			await this.store.audit('account.password_linked', { userId: user.id, ip: c.ip, detail: { email: pending.email } });
			return true;
		}
		if (pending.kind === 'oidc') {
			if (!(await this.store.linkOidc(user.id, { issuer: pending.oidc_issuer, subject: pending.oidc_subject }))) return false;
			await this.store.setEmails(user.id, splitEmails(pending.oidc_emails), 'oidc');
			await this.store.audit('account.oidc_linked', { userId: user.id, ip: c.ip, detail: { subject: pending.oidc_subject } });
			return true;
		}
		const who = { id: pending.github_id, login: pending.github_login, name: pending.github_name ?? pending.github_login };
		if (!(await this.useGithubToken(user, who, pending.github_token ?? '', pending.github_scopes.split(' ')))) return false;
		await this.store.audit('account.github_linked', { userId: user.id, ip: c.ip, detail: { login: pending.github_login } });
		return true;
	}

	/** Signs in a user who just used their passkey and linked the held sign-in (linkPending). Returns the cookies to set. */
	private async passkeySignIn(c: Ctx, user: User): Promise<string[]> {
		const pending = c.pending!;
		await this.endPending(pending);
		const { token } = await this.store.createSession(user.id, c.ip, String(c.req.headers['user-agent'] ?? ''), { passkey: true });
		await this.store.audit('account.signin', { userId: user.id, ip: c.ip, detail: { with: `${pending.kind}+passkey` } });
		return [this.sessionCookie(token), this.clearPendingCookie(pending)];
	}

	// ---- a held sign-in, GitHub's, an OpenID Connect provider's or an email's ----

	private endPending(p: Pending) {
		return p.kind === 'oidc' ? this.store.endOidcSignin(p.id) : p.kind === 'password' ? this.store.endPasswordSignin(p.id) : this.store.endGithubSignin(p.id);
	}

	private clearPendingCookie(p: Pending) {
		return p.kind === 'oidc' ? this.clearOidcCookie() : p.kind === 'password' ? this.clearPasswordCookie() : this.clearGithubCookie();
	}

	/**
	 * Who a held sign-in is, as its pages name it: the provider, the login or email it signed in as,
	 * and what one of its identities is called ("GitHub account", "email address").
	 */
	private pendingWho(p: Pending): { provider: string; as: string; account: string } {
		if (p.kind === 'github') return { provider: 'GitHub', as: p.github_login, account: 'GitHub account' };
		if (p.kind === 'password') return { provider: 'your email', as: p.email, account: 'email address' };
		const provider = this.ssoProvider(p.provider)?.oidc.c.name ?? 'SSO';
		return { provider, as: splitEmails(p.oidc_emails)[0] ?? p.oidc_name ?? p.oidc_subject, account: `${provider} account` };
	}

	/** How Admin > Users names an account's verified sign-in identities: GitHub login, the OIDC provider's email, the email it signs in with. */
	private identityOf(u: User): Html {
		const parts: Html[] = [];
		if (u.github_login) parts.push(html`GitHub: <span class="mono">${u.github_login}</span>`);
		if (u.oidc_subject) parts.push(html`${this.issuerName(u.oidc_issuer)}: <span class="mono">${splitEmails(u.oidc_emails)[0] ?? u.oidc_subject}</span>`);
		if (u.password_email) parts.push(html`Email: <span class="mono">${u.password_email}</span>`);
		return parts.length ? html`${parts.flatMap((p, i) => (i ? [html`<br>`, p] : [p]))}` : html`—`;
	}

	/** The display name a new account starts with. */
	private pendingName(p: Pending): string {
		if (p.kind === 'password') return p.email.slice(0, p.email.indexOf('@')).slice(0, 60);
		return p.kind === 'github' ? (p.github_name ?? p.github_login) : (p.oidc_name ?? '');
	}

	/** The account the held sign-in's identity already belongs to, if any. */
	private async pendingOwner(p: Pending) {
		if (p.kind === 'password') {
			const identity = await this.store.getPasswordIdentityById(p.identity_id);
			return identity?.user_id ? this.store.getUser(identity.user_id) : undefined;
		}
		return p.kind === 'github' ? this.store.getUserByGithubId(p.github_id) : this.store.getUserByOidc(p.oidc_issuer, p.oidc_subject);
	}

	/** What to say when the held sign-in's identity turns out to have an account already. */
	private pendingTaken(p: Pending): string {
		return p.kind === 'github' ? GITHUB_TAKEN : `This ${this.pendingWho(p).account} already has an account here. Sign in again.`;
	}

	/** Why `user` can't take the held sign-in's identity: it signs in with another one of that kind. */
	private pendingClash(p: Pending, user: User): string | undefined {
		if (p.kind === 'github') {
			return user.github_id && user.github_id !== p.github_id ? `That account signs in with another GitHub account (${user.github_login}). Sign in with that one.` : undefined;
		}
		if (p.kind === 'password') {
			return user.password_email && user.password_email !== p.email ? `That account signs in with another email address (${user.password_email}). Sign in with that one.` : undefined;
		}
		// One OpenID Connect identity an account: Google's or the gateway's own provider's.
		const other = user.oidc_subject && (user.oidc_issuer !== p.oidc_issuer || user.oidc_subject !== p.oidc_subject);
		return other ? `That account signs in with another ${this.issuerName(user.oidc_issuer)} account. Sign in with that one.` : undefined;
	}

	/** What an audit row says about whose sign-in made or linked an account. */
	private pendingDetail(p: Pending): Record<string, string> {
		if (p.kind === 'password') return { email: p.email };
		return p.kind === 'github' ? { login: p.github_login } : { oidc: p.oidc_subject };
	}

	/** The held sign-in's verified email addresses: the provider's, the confirmed email, or GitHub's read with its token. */
	private async pendingEmails(p: Pending): Promise<string[]> {
		if (p.kind === 'password') return [p.email];
		if (p.kind === 'oidc') return splitEmails(p.oidc_emails);
		const token = this.github?.open(p.github_token);
		if (!token) return [];
		return (await this.github!.emails(token).catch((err) => void console.error('GitHub: reading verified emails:', (err as Error).message))) ?? [];
	}

	/**
	 * How the held sign-in may make an account without an invite (WHC_SIGNUP, config.ts): a GitHub
	 * login on the allow-list (WHC_GITHUB_ALLOW), a verified email at one of WHC_SIGNUP_DOMAINS, or
	 * by open sign-up. Undefined when it may not (WHC_SIGNUP=invite, or none of the above apply).
	 */
	private async signupBy(p: Pending): Promise<'allow-list' | 'domain' | 'open' | undefined> {
		if (this.config.signup === 'invite') return undefined;
		if (p.kind === 'github' && this.github?.allowed(p.github_login)) return 'allow-list';
		const domains = this.config.signupDomains;
		if (domains?.length && signupDomainAllowed(await this.pendingEmails(p), domains)) return 'domain';
		return this.config.signup === 'open' ? 'open' : undefined;
	}

	/**
	 * Why open sign-up can't make this account now, or undefined when it can: too many accounts from
	 * this address or from everyone today (SIGNUP_LIMITS), or a held sign-in with no verified email.
	 * Asked when the page shows and again when the account is made.
	 */
	private async openSignupRefusal(c: Ctx): Promise<{ status: number; error: string; wait?: number } | undefined> {
		const wait = this.signups.wait(c.ip);
		if (wait) return { status: 429, error: `Too many new accounts for now. Try again in ${waitText(wait)}.`, wait };
		const p = c.pending!;
		const emails = await this.pendingEmails(p);
		if (!emails.length) {
			return { status: 403, error: p.kind === 'github' ? NO_VERIFIED_EMAIL : `Your ${this.pendingWho(p).account} has no verified email address. Verify one there, then reload this page.` };
		}
		return undefined;
	}

	/** May the held sign-in make an account now? The refusal when it may not, as JSON. */
	private async signupRefused(c: Ctx): Promise<boolean> {
		const by = await this.signupBy(c.pending!);
		const refused = !by ? { status: 403, error: 'You need an invite to make an account.' } : by === 'open' ? await this.openSignupRefusal(c) : undefined;
		if (!refused) return false;
		if (refused.wait) c.res.setHeader('retry-after', String(refused.wait));
		this.json(c, refused.status, { error: refused.error });
		return true;
	}

	// ---- an account for a sign-in: GitHub's, an OpenID Connect provider's or an email's ----

	/** Signed in with no account here: make one (open sign-up, allow-listed or at a sign-up domain), use an invite, or link one from before. */
	private async signupPage(c: Ctx) {
		const g = c.pending!;
		const by = await this.signupBy(g);
		const refused = by === 'open' ? await this.openSignupRefusal(c) : undefined;
		const { provider, as, account } = this.pendingWho(g);
		const github = g.kind === 'github';
		const settings = github && this.github ? `${this.github.c.web}/settings/emails` : '';
		this.page(
			c,
			'Make your account',
			html`<section class="card">
				<h1>${by ? 'Make your account' : 'Almost in'}</h1>
				<p>You're signed in ${github ? 'to' : 'with'} ${provider} as <strong>${as}</strong>.</p>
				${!by
					? html`<p>${this.config.rpName} is invite-only for now. Open the invite link an admin sent you to make your account with this ${account}${this.managedSite ? html`, or <a href="/request-access">request access</a>` : ''}.</p>`
					: refused
						? html`<p class="error" data-signup-refused>${refused.error}${settings && refused.status === 403 ? html` <a href="${settings}" target="_blank" rel="noopener">Your GitHub email settings</a>.` : ''}</p>`
						: html`<p>New here? Choose a display name, then create a passkey on this device. Your passkey confirms what you do to a machine${g.kind === 'password' ? '' : "; there's no password"}.${this.passkeysOptional ? ' On this gateway a passkey is optional: without one, a recent sign-in confirms it.' : ''} Already have an account from before? Use <strong>Confirm with passkey</strong> below instead.</p>
							<form data-invite="/signup">
								<label>Display name <input name="name" required maxlength="60" autocomplete="name" value="${this.pendingName(g)}"></label>
								<label>Name for this passkey <input name="passkeyName" maxlength="60" placeholder="e.g. MacBook Touch ID"></label>
								<button class="primary" type="submit">Create passkey</button>
								${this.withoutPasskeyButton('/signup/without-passkey')}
							</form>
							${this.demo
								? html`<form method="post" action="/signup/demo" class="inline" data-signup-demo>
										<input type="hidden" name="name" value="${this.pendingName(g)}">
										<button>Skip the passkey (demo only)</button>
									</form>`
								: ''}`}
				<h2>${github ? 'Had an account before GitHub sign-in?' : 'Already have an account here?'}</h2>
				<p>Confirm with its passkey to sign in with ${github || g.kind === 'password' ? as : provider} from now on.</p>
				<button data-passkey="signin" data-next="/">Confirm with passkey</button>
				<p class="error" data-error hidden></p>
			</section>
			<form method="post" action="/signout" class="footer-form"><button class="link">Use another ${account}</button></form>`,
			{ narrow: true }
		);
	}

	private async signupOptions(c: Ctx, body: Record<string, unknown>) {
		if (await this.signupRefused(c)) return;
		const name = String(body.name ?? '').trim().slice(0, 60);
		if (!name) return this.json(c, 400, { error: 'Choose a display name.' });
		const pendingUser = { name, webauthn_user_id: crypto.randomBytes(16).toString('base64url') };
		this.json(c, 200, await this.passkeys.registrationOptions(pendingUser, [], `signup:${c.pending!.id}`));
	}

	private async signupVerify(c: Ctx, body: Record<string, unknown>) {
		const g = c.pending!;
		if (await this.signupRefused(c)) return;
		const by = (await this.signupBy(g))!;
		const cred = await this.passkeys.verifyRegistration(body.ceremonyId, body.response, `signup:${g.id}`);
		if (!cred) return this.json(c, 400, { error: 'The passkey could not be created.' });
		const name = String(body.name ?? '').trim().slice(0, 60);
		if (!name) return this.json(c, 400, { error: 'Choose a display name.' });
		if (await this.pendingOwner(g)) return this.json(c, 409, { error: this.pendingTaken(g) });
		const user = await this.store.createUser(name, false);
		await this.store.db.query('update users set webauthn_user_id = $2 where id = $1', [user.id, cred.webauthnUserId]);
		if (!(await this.linkPending(c, user))) {
			await this.store.db.query('delete from users where id = $1', [user.id]);
			return this.json(c, 409, { error: this.pendingTaken(g) });
		}
		if (by === 'open') this.signups.note(c.ip);
		await this.store.addPasskey({ id: cred.id, user_id: user.id, public_key: cred.publicKey, counter: cred.counter, transports: cred.transports, name: String(body.passkeyName ?? '').trim().slice(0, 60) || 'Passkey' });
		await this.store.audit('account.created', { userId: user.id, ip: c.ip, detail: { ...this.pendingDetail(g), by } });
		await this.store.audit('account.passkey_added', { userId: user.id, ip: c.ip });
		this.json(c, 200, { ok: true, next: '/' }, await this.passkeySignIn(c, user));
	}

	/** Where passkeys are optional: the button in a sign-up or invite form that makes the account without one. */
	private withoutPasskeyButton(action: string): Html | '' {
		return this.passkeysOptional ? html`<button type="submit" formmethod="post" formaction="${action}" data-no-passkey>Continue without a passkey</button>` : '';
	}

	/** Signs in a user just made without a passkey, from the held sign-in. Returns the cookies to set. */
	private async signInWithoutPasskey(c: Ctx, user: User, via: string): Promise<string[]> {
		const g = c.pending!;
		await this.endPending(g);
		const { token } = await this.store.createSession(user.id, c.ip, String(c.req.headers['user-agent'] ?? ''), { passkey: false });
		await this.store.audit('account.signin', { userId: user.id, ip: c.ip, detail: { with: via } });
		return [this.sessionCookie(token), this.clearPendingCookie(g)];
	}

	/**
	 * Sign-up without a passkey: a local preview's (WHC_DEMO, loopback only: config.ts), which a
	 * loopback IP address can't have, as its demo people have none; or anyone's where passkeys are
	 * optional (WHC_PASSKEYS=optional). The same checks, then the account and a session. A refusal
	 * shows the sign-up page again, which says why.
	 */
	private async signupWithoutPasskey(c: Ctx, body: Record<string, unknown>, why: 'demo' | 'optional') {
		const g = c.pending!;
		const by = await this.signupBy(g);
		if (!by || (by === 'open' && (await this.openSignupRefusal(c)))) return this.redirect(c, '/signup');
		const name = String(body.name ?? '').trim().slice(0, 60) || this.pendingName(g);
		if (await this.pendingOwner(g)) return this.message(c, 409, 'Already made', this.pendingTaken(g));
		const user = await this.store.createUser(name, false);
		if (!(await this.linkPending(c, user))) {
			await this.store.db.query('delete from users where id = $1', [user.id]);
			return this.message(c, 409, 'Already made', this.pendingTaken(g));
		}
		if (by === 'open') this.signups.note(c.ip);
		await this.store.audit('account.created', { userId: user.id, ip: c.ip, detail: { ...this.pendingDetail(g), by, ...(why === 'demo' ? { demo: true } : { passkey: false }) } });
		this.redirect(c, '/', await this.signInWithoutPasskey(c, user, why === 'demo' ? 'demo' : g.kind));
	}

	/** Not this account after all: forget it here (GitHub or the provider keeps its own sign-in). */
	private async cancelSignup(c: Ctx) {
		const g = c.pending!;
		await this.endPending(g);
		const token = g.kind === 'github' ? this.github?.open(g.github_token) : undefined;
		if (token) await this.github!.revoke(token);
		this.redirect(c, '/', this.clearPendingCookie(g));
	}

	private async authOptions(c: Ctx, body: Record<string, unknown>) {
		if (body.purpose === 'stepup') {
			if (!c.auth) return this.json(c, 401, { error: "You're signed out. Reload the page and sign in again." });
			const allow = await this.store.listPasskeys(c.auth.user.id);
			return this.json(c, 200, await this.passkeys.authenticationOptions(`stepup:${c.auth.session.id}`, allow));
		}
		// A passkey alone signs no one in: it links the GitHub (or OpenID Connect, or email) account just signed in with to an account from before.
		if (!c.pending) return this.json(c, 401, { error: 'Sign in with GitHub first.' });
		this.json(c, 200, await this.passkeys.authenticationOptions(`link:${c.pending.id}`));
	}

	private async authVerify(c: Ctx, body: Record<string, unknown>) {
		if (body.purpose === 'stepup') {
			if (!c.auth) return this.json(c, 401, { error: "You're signed out. Reload the page and sign in again." });
			const user = await this.passkeys.verifyAuthentication(body.ceremonyId, body.response, `stepup:${c.auth.session.id}`);
			if (!user || user.id !== c.auth.user.id) return this.json(c, 400, { error: 'That passkey could not be verified.' });
			await this.store.markStepup(c.auth.session.id);
			return this.json(c, 200, { ok: true });
		}
		const g = c.pending;
		if (!g) return this.json(c, 401, { error: 'Sign in with GitHub first.' });
		const user = await this.passkeys.verifyAuthentication(body.ceremonyId, body.response, `link:${g.id}`);
		if (!user) return this.json(c, 400, { error: 'That passkey could not be verified.' });
		const clash = this.pendingClash(g, user);
		if (clash) return this.json(c, 409, { error: clash });
		if (!(await this.linkPending(c, user))) return this.json(c, 409, { error: this.pendingTaken(g) });
		this.json(c, 200, { ok: true, next: '/' }, await this.passkeySignIn(c, user));
	}

	/** The browser's passkey prompt failed. Only the page sees why, so it reports here for the log. */
	private promptFailed(c: Ctx, body: Record<string, unknown>) {
		const field = (v: unknown, max: number) => String(v ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, max);
		const ms = Math.max(0, Math.floor(Number(body.ms)) || 0);
		console.log(
			`passkey prompt failed: ${field(body.ceremony, 20)} ${field(body.name, 40)} after ${ms}ms: ${field(body.message, 300)} (ip ${c.ip}, ${field(c.req.headers['user-agent'], 200)})`
		);
		this.json(c, 200, { ok: true });
	}

	/** Enroll a locally generated mTLS key after both device-key proof and recent passkey confirmation. */
	private async mtlsEnroll(c: Ctx, body: Record<string, unknown>) {
		if (!this.mtlsAuthority) return this.json(c, 404, { error: 'Native mTLS is not enabled on this Gateway.' });
		const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
		const csr = typeof body.csr === 'string' ? body.csr : '';
		const signature = typeof body.deviceSignature === 'string' ? body.deviceSignature : '';
		const role = body.role;
		if (role !== 'wheelhouse-client' && role !== 'machine-connector') return this.json(c, 400, { error: 'Certificate role must be wheelhouse-client or machine-connector.' });
		const device = await this.store.getDevice(deviceId);
		if (!device || device.user_id !== c.auth!.user.id || device.revoked_at) return this.json(c, 404, { error: 'Device not found.' });
		if (!verify(device.public_key, mtlsCsrMessage(deviceId, csr), signature)) return this.json(c, 401, { error: 'The enrolled device did not sign this CSR.' });
		let previous;
		if (body.previousSerial !== undefined) {
			if (typeof body.previousSerial !== 'string') return this.json(c, 400, { error: 'Invalid previous certificate serial.' });
			previous = await this.mtlsAuthority.certificate(body.previousSerial);
			if (!previous || previous.userId !== c.auth!.user.id || previous.deviceId !== deviceId || previous.role !== role) return this.json(c, 404, { error: 'Previous certificate not found.' });
		}
		if (!(await this.stepup(c, body, `enroll a native certificate for ${device.name}`))) return;
		let issued;
		try {
			issued = await this.mtlsAuthority.issue(csr, deviceId, c.auth!.user.id, role as MtlsClientRole);
		} catch {
			return this.json(c, 400, { error: 'The certificate request is invalid or could not be signed.' });
		}
		if (previous) {
			const revoked = await this.mtlsAuthority.revoke(previous.serial, c.auth!.user.id);
			if (revoked) this.revokeMtls(revoked.serial);
		}
		await this.store.audit('mtls.certificate_issued', { userId: c.auth!.user.id, deviceId, ip: c.ip, detail: { serial: issued.serial, fingerprint: issued.fingerprint, expiresAt: issued.expiresAt } });
		return this.json(c, 201, issued);
	}

	/** Immediate certificate revocation; the runtime also closes any live TLS socket using it. */
	private async mtlsRevoke(c: Ctx, body: Record<string, unknown>) {
		if (!this.mtlsAuthority) return this.json(c, 404, { error: 'Native mTLS is not enabled on this Gateway.' });
		if (typeof body.serial !== 'string' || body.serial.length > 128) return this.json(c, 400, { error: 'Invalid certificate serial.' });
		if (!(await this.stepup(c, body, 'revoke a native certificate'))) return;
		const record = await this.mtlsAuthority.revoke(body.serial, c.auth!.user.id);
		if (!record) return this.json(c, 404, { error: 'Certificate not found.' });
		this.revokeMtls(record.serial);
		await this.store.audit('mtls.certificate_revoked', { userId: c.auth!.user.id, deviceId: record.deviceId, ip: c.ip, detail: { serial: record.serial } });
		return this.json(c, 200, { revoked: true, serial: record.serial, at: record.revokedAt });
	}

	/** Passkeys are optional on this gateway (WHC_PASSKEYS=optional): a recent sign-in confirms what a passkey would. */
	private get passkeysOptional(): boolean {
		return this.config.passkeys === 'optional';
	}

	/**
	 * Whether a session's step-up is fresh: a passkey in the last 15 minutes or, where passkeys are
	 * optional, signing in in the last 15 minutes. A session's created_at is when it signed in:
	 * rotating its token keeps it.
	 */
	private fresh(s: Session): boolean {
		return this.store.stepupFresh(s) || (this.passkeysOptional && this.store.now() - s.created_at < STEPUP_FRESH);
	}

	/** The control-plane page this request came from (its Referer, same origin only), to come back to after signing in again. */
	private cameFrom(c: Ctx): string {
		try {
			const ref = new URL(String(c.req.headers.referer ?? ''));
			if (ref.origin === controlOrigin(this.config)) return safeNext(ref.pathname + ref.search);
		} catch {
			// no usable Referer
		}
		return '/';
	}

	/**
	 * A passkey sign-in from the last 15 minutes, or one carried in the form's `stepup` field; where
	 * passkeys are optional, signing in in the last 15 minutes too. Otherwise renders a page that
	 * confirms with the passkey and re-posts the same form or, where passkeys are optional, signs in again.
	 */
	private async stepup(c: Ctx, body: Record<string, unknown>, what: string, opts: { formAction?: string } = {}): Promise<boolean> {
		const auth = c.auth!;
		if (this.fresh(auth.session)) return true;
		if (typeof body.stepup === 'string' && body.stepup) {
			try {
				const s = JSON.parse(body.stepup);
				const user = await this.passkeys.verifyAuthentication(s.ceremonyId, s.response, `stepup:${auth.session.id}`);
				if (user && user.id === auth.user.id) {
					await this.store.markStepup(auth.session.id);
					return true;
				}
			} catch {
				// fall through to asking again
			}
		}
		const fields = Object.entries(body)
			.filter(([k]) => k !== 'stepup')
			.map(([k, v]) => html`<input type="hidden" name="${k}" value="${String(v)}">`);
		const passkeyForm = html`<form method="post" action="${c.url.pathname}" data-stepup-form="now">
					${fields}
					<input type="hidden" name="stepup" value="">
					<button class="primary" type="submit">Confirm with passkey</button>
				</form>`;
		// Where passkeys are optional, signing in again confirms it too, and is the only way without a passkey.
		const hasPasskey = this.passkeysOptional && (await this.store.listPasskeys(auth.user.id)).length > 0;
		const again = html`<form method="post" action="/signout" data-signin-again>
					<input type="hidden" name="next" value="${this.cameFrom(c)}">
					<button class="${hasPasskey ? '' : 'primary'}" type="submit">Sign in again</button>
				</form>`;
		this.page(
			c,
			'Confirm it is you',
			html`<section class="card">
				<h1>Confirm it is you</h1>
				${this.passkeysOptional
					? html`<p>To ${what}, ${hasPasskey ? 'confirm with your passkey, or sign in again' : 'sign in again'}: you signed in more than 15 minutes ago. You won't be asked again for 15 minutes.</p>
						${hasPasskey ? passkeyForm : ''}
						${again}
						<p class="small muted">Signing in again signs you out here first, then brings you back to do it again.</p>`
					: html`<p>To ${what}, confirm with your passkey. You won't be asked again for 15 minutes.</p>
						${passkeyForm}`}
				<p class="error" data-error hidden></p>
				<p><a href="/machines">Cancel</a></p>
			</section>`,
			{ narrow: true, status: 401, formAction: opts.formAction }
		);
		return false;
	}

	/**
	 * 'now' when a form must confirm with the passkey before it is sent. Where passkeys are optional it
	 * never is: the form is sent, and stepup() asks for a passkey or a new sign-in when it needs one.
	 */
	private stepupMode(c: Ctx): string {
		return (c.auth && this.fresh(c.auth.session)) || this.passkeysOptional ? '' : 'now';
	}

	/** Where passkeys are optional, what that means and what it weakens: shown on Account and Admin. */
	private passkeysOptionalNote(): Html | '' {
		return this.passkeysOptional
			? html`<div class="warning" data-passkeys-optional><p><strong>Passkeys are optional on this gateway.</strong> Signing in within the last 15 minutes, with any way of signing in, confirms what a passkey would: approving a computer, opening remote access and the rest. That is weaker: a stolen sign-in session can approve computers and remote access too.</p></div>`
			: '';
	}

	/** Signs out; `next`, from a step-up page's Sign in again, is where signing in again comes back to. */
	private async signOut(c: Ctx, everywhere: boolean, next?: unknown) {
		const { session, user } = c.auth!;
		if (everywhere) {
			await this.store.endAllSessions(user.id);
			await this.relay.endSessions({ userId: user.id }, 'signed_out_everywhere', c.ip);
		} else {
			await this.store.endSession(session.id);
			await this.relay.endSessions({ controlSessionId: session.id }, 'signed_out', c.ip);
		}
		await this.store.audit(everywhere ? 'account.signout_everywhere' : 'account.signout', { userId: user.id, ip: c.ip });
		this.redirect(c, typeof next === 'string' && next ? `/?next=${encodeURIComponent(safeNext(next))}` : '/', [this.clearCookie(), this.clearGithubCookie(), this.clearOidcCookie(), this.clearPasswordCookie()]);
	}

	// ---- invites ----

	/**
	 * An invite, for someone signed in to GitHub: a signup invite makes the account for the GitHub
	 * account held for this browser; a recovery invite adds a passkey to the account it names, which
	 * must be the one signed in, or (from before GitHub sign-in) the one this GitHub account then links to.
	 */
	private async usableInvite(c: Ctx, token: string): Promise<{ invite: Invite; user?: User } | string> {
		const invite = await this.store.findUsableInvite(token);
		if (!invite) return 'This invite has expired, been used, or been revoked. Ask an admin for a new one.';
		if (invite.kind === 'signup') {
			if (c.auth) return `You already have an account, ${c.auth.user.name}. This invite is for someone new.`;
			if (invite.github_login && invite.github_login !== (c.pending?.kind === 'github' ? c.pending.github_login.toLowerCase() : undefined)) {
				return 'This invite is for another GitHub account. Sign in with the account it is for.';
			}
			return { invite };
		}
		const user = invite.user_id ? await this.store.getUser(invite.user_id) : undefined;
		if (!user) return 'This invite is no longer valid.';
		if (c.auth ? c.auth.user.id !== user.id : this.pendingClash(c.pending!, user)) {
			return `This recovery invite is for another account. Sign in with the ${c.pending ? this.pendingWho(c.pending).account : 'GitHub account'} it is for.`;
		}
		return { invite, user };
	}

	private async invitePage(c: Ctx, token: string) {
		const found = await this.usableInvite(c, token);
		if (typeof found === 'string') return this.message(c, 410, 'Invite not valid', found);
		const recoveryUser = found.user;
		const who = c.pending ? this.pendingWho(c.pending) : c.auth?.user.github_login ? { provider: 'GitHub', as: c.auth.user.github_login } : undefined;
		this.page(
			c,
			recoveryUser ? 'Add a passkey' : 'Make your account',
			html`<section class="card">
				<h1>${recoveryUser ? `Add a passkey for ${recoveryUser.name}` : 'Make your account'}</h1>
				<p>${recoveryUser ? 'This recovery invite lets you add a new passkey to your account.' : `You've been invited to ${this.config.rpName}. Choose a display name, then create a passkey on this device: it confirms what you do to a machine.${c.pending?.kind === 'password' ? '' : " There's no password."}`}</p>
				${who ? html`<p class="small muted">You sign in with ${who.provider} as <strong>${who.as}</strong>.</p>` : ''}
				${recoveryUser || !this.passkeysOptional ? '' : html`<p class="small muted">On this gateway a passkey is optional: without one, a recent sign-in confirms what you do to a machine.</p>`}
				<form data-invite="/invite/${token}">
					${recoveryUser ? '' : html`<label>Display name <input name="name" required maxlength="60" autocomplete="name" value="${c.pending ? this.pendingName(c.pending) : ''}"></label>`}
					<label>Name for this passkey <input name="passkeyName" maxlength="60" placeholder="e.g. MacBook Touch ID"></label>
					<button class="primary" type="submit">Create passkey</button>
					${recoveryUser ? '' : this.withoutPasskeyButton(`/invite/${token}/without-passkey`)}
				</form>
				<p class="error" data-error hidden></p>
			</section>`,
			{ narrow: true }
		);
	}

	private async inviteOptions(c: Ctx, token: string, body: Record<string, unknown>) {
		const found = await this.usableInvite(c, token);
		if (typeof found === 'string') return this.json(c, 410, { error: found });
		const { invite, user } = found;
		if (user) return this.json(c, 200, await this.passkeys.registrationOptions(user, await this.store.listPasskeys(user.id), `invite:${invite.id}`));
		const name = String(body.name ?? '').trim().slice(0, 60);
		if (!name) return this.json(c, 400, { error: 'Choose a display name.' });
		const pendingUser = { name, webauthn_user_id: crypto.randomBytes(16).toString('base64url') };
		this.json(c, 200, await this.passkeys.registrationOptions(pendingUser, [], `invite:${invite.id}`));
	}

	private async inviteVerify(c: Ctx, token: string, body: Record<string, unknown>) {
		const found = await this.usableInvite(c, token);
		if (typeof found === 'string') return this.json(c, 410, { error: found });
		const { invite } = found;
		const cred = await this.passkeys.verifyRegistration(body.ceremonyId, body.response, `invite:${invite.id}`);
		if (!cred) return this.json(c, 400, { error: 'The passkey could not be created.' });
		const passkeyName = String(body.passkeyName ?? '').trim().slice(0, 60) || 'Passkey';
		let user = found.user;
		if (user) {
			if (user.webauthn_user_id !== cred.webauthnUserId) return this.json(c, 410, { error: 'This invite is no longer valid.' });
			if (!c.auth && !(await this.linkPending(c, user))) return this.json(c, 409, { error: this.pendingTaken(c.pending!) });
			if (!(await this.store.consumeInvite(invite.id, user.id))) return this.json(c, 410, { error: 'This invite was just used.' });
		} else {
			const name = String(body.name ?? '').trim().slice(0, 60);
			if (!name) return this.json(c, 400, { error: 'Choose a display name.' });
			if (await this.pendingOwner(c.pending!)) return this.json(c, 409, { error: this.pendingTaken(c.pending!) });
			user = await this.store.createUser(name, invite.is_admin);
			// The passkey carries the user handle chosen at options time.
			await this.store.db.query('update users set webauthn_user_id = $2 where id = $1', [user.id, cred.webauthnUserId]);
			if (!(await this.linkPending(c, user))) {
				await this.store.db.query('delete from users where id = $1', [user.id]);
				return this.json(c, 409, { error: this.pendingTaken(c.pending!) });
			}
			if (!(await this.store.consumeInvite(invite.id, user.id))) {
				await this.store.db.query('delete from users where id = $1', [user.id]);
				return this.json(c, 410, { error: 'This invite was just used.' });
			}
			await this.store.audit('account.created', { userId: user.id, ip: c.ip, detail: { ...this.pendingDetail(c.pending!), by: 'invite' } });
		}
		await this.store.addPasskey({ id: cred.id, user_id: user.id, public_key: cred.publicKey, counter: cred.counter, transports: cred.transports, name: passkeyName });
		await this.store.audit('invite.used', { userId: user.id, ip: c.ip, detail: { invite: invite.id, kind: invite.kind } });
		await this.store.audit('account.passkey_added', { userId: user.id, ip: c.ip });
		if (c.auth) return this.json(c, 200, { ok: true, next: '/account' });
		this.json(c, 200, { ok: true, next: '/' }, await this.passkeySignIn(c, user));
	}

	/**
	 * A signup invite used without a passkey, where passkeys are optional (WHC_PASSKEYS=optional): the
	 * account for the sign-in held for this browser, as inviteVerify makes it, then a session. A
	 * recovery invite is for adding a passkey, so it always makes one.
	 */
	private async inviteWithoutPasskey(c: Ctx, token: string, body: Record<string, unknown>) {
		const found = await this.usableInvite(c, token);
		if (typeof found === 'string') return this.message(c, 410, 'Invite not valid', found);
		const { invite } = found;
		const g = c.pending;
		if (found.user || !g) return this.message(c, 400, 'A passkey is needed', 'A recovery invite adds a passkey to your account: use Create passkey.');
		const name = String(body.name ?? '').trim().slice(0, 60) || this.pendingName(g);
		if (await this.pendingOwner(g)) return this.message(c, 409, 'Already made', this.pendingTaken(g));
		const user = await this.store.createUser(name, invite.is_admin);
		if (!(await this.linkPending(c, user))) {
			await this.store.db.query('delete from users where id = $1', [user.id]);
			return this.message(c, 409, 'Already made', this.pendingTaken(g));
		}
		if (!(await this.store.consumeInvite(invite.id, user.id))) {
			await this.store.db.query('delete from users where id = $1', [user.id]);
			return this.message(c, 410, 'Invite not valid', 'This invite was just used.');
		}
		await this.store.audit('account.created', { userId: user.id, ip: c.ip, detail: { ...this.pendingDetail(g), by: 'invite', passkey: false } });
		await this.store.audit('invite.used', { userId: user.id, ip: c.ip, detail: { invite: invite.id, kind: invite.kind } });
		this.redirect(c, '/', await this.signInWithoutPasskey(c, user, g.kind));
	}

	// ---- machines ----

	/**
	 * Every machine of a user's as the fleet pages show it: hosted ones (refreshed from their
	 * provisioner) and their own, which leaves out the devices hosted machines' connectors became.
	 */
	private async fleet(userId: string): Promise<{ views: MachineView[]; devices: Device[]; mates: MateView[] }> {
		const hostedRows = await Promise.all((await this.store.listHosted(userId)).map((m) => this.hosted.refresh(m)));
		const live = hostedRows.filter((m) => m.state !== 'deleted');
		const hostedDevices = new Set(live.map((m) => m.device_id).filter(Boolean));
		const [allDevices, rawMates, keys] = await Promise.all([this.store.listDevices(userId), this.store.listMates(userId), this.store.listSshKeys(userId)]);
		const devices = allDevices.filter((d) => !hostedDevices.has(d.id));
		const keyDevices = new Set(keys.map((key) => key.device_id));
		const byDevice = new Map(allDevices.map((device) => [device.id, device]));
		const hostedById = new Map(live.map((machine) => [machine.id, machine]));
		const mates: MateView[] = rawMates.map((mate) => {
			if (!mate.home) return mate;
			const parentId = mate.parent_ref.startsWith('device:') ? mate.parent_ref.slice('device:'.length) : '';
			const machineId = mate.machine_ref.startsWith('hosted:') ? mate.machine_ref.slice('hosted:'.length) : '';
			const machine = hostedById.get(machineId);
			const homeTasks = machine?.device_id
				? this.hub.link(machine.device_id)?.activity?.homes?.find((home) => home.name === mate.home)?.tasks
				: undefined;
			return { ...mate, parentName: byDevice.get(parentId)?.name ?? 'a computer', homeTasks };
		});
		const now = Date.now();
		const expected = this.hosted.provisioner?.expected;
		const hostedViews = await Promise.all(
			live.map(async (m): Promise<MachineView> => {
				const reachable = this.hosted.isReachable(m);
				const drainBlocked = m.state === 'running' && !!this.hosted.drainBlocker(m);
				const stopsAt = m.state === 'running' && m.plan === 'auto' && !pairing(m) ? (await this.hosted.lastActive(m)) + IDLE_STOP : undefined;
				return {
					ref: `hosted:${m.id}`,
					kind: 'hosted',
					name: m.name,
					hosted: m,
					device: m.device_id ? await this.store.getDevice(m.device_id) : undefined,
					reachable,
					firstmate: m.crew === 'first',
					status: hostedStatus(m, reachable),
					usage: this.hosted.usage(m, now),
					stopsAt,
					expectedMs: m.state === 'provisioning' ? expected?.createMs : expected?.startMs,
					drainBlocked
				};
			})
		);
		const ownViews = devices.map((d): MachineView => {
			const online = this.hub.isOnline(d.id);
			const linkedOnly = d.last_connected_at === null && keyDevices.has(d.id);
			return {
				ref: `device:${d.id}`,
				kind: 'own',
				name: d.name,
				device: d,
				reachable: online,
				firstmate: true,
				status: linkedOnly
					? { word: 'Linked computer', tone: 'good' }
					: online
						? { word: 'Online', tone: 'good' }
						: this.hub.connected(d.id)
							? { word: 'Remotes off', tone: 'off' }
							: { word: 'Offline', tone: 'off' }
			};
		});
		return { views: [...hostedViews, ...ownViews], devices, mates };
	}

	private async linkedComputers(userId: string, m: HostedMachine): Promise<LinkedComputerView[]> {
		const [keys, signed, passkeys] = await Promise.all([this.store.listSshKeys(userId), this.store.getMateList(m.id), this.store.listPasskeys(userId)]);
		const computers = parseMateList(signed?.content)?.computers ?? [];
		let signerId = '';
		try {
			signerId = signed ? String((JSON.parse(signed.assertion) as { id?: unknown }).id ?? '') : '';
		} catch {
			// A malformed stored assertion cannot name a passkey in the UI.
		}
		const passkeyName = passkeys.find((passkey) => passkey.id === signerId)?.name;
		const refusal = this.hosted.sshRefusal(m, signed?.version);
		const rows = await Promise.all(keys.map(async (key): Promise<LinkedComputerView | undefined> => {
			const device = await this.store.getDevice(key.device_id);
			if (!device || device.user_id !== userId || device.revoked_at) return undefined;
			const approved = computers.some((computer) => computer.id === device.id && computer.ssh === key.public_key);
			return {
				key,
				device,
				machineId: m.id,
				machineName: m.name,
				shortCode: sshShortCode(key.public_key),
				approved,
				...(approved && signed ? { approvedAt: signed.signed_at, ...(passkeyName ? { passkeyName } : {}) } : {}),
				tookApproval: approved && this.hosted.sshKeysReady(m, device.id, signed?.version),
				...(approved && refusal ? { refusal } : {}),
				liveConnections: this.mateLink?.liveDials(m.id, device.id) ?? 0,
				lastUsedAt: await this.store.lastMateDial(userId, device.id, m.id)
			};
		}));
		return rows.filter((row): row is LinkedComputerView => !!row);
	}

	private async machinesPage(c: Ctx) {
		const user = c.auth!.user;
		const { views, devices, mates } = await this.fleet(user.id);
		const sessions = await this.store.listLiveRelaySessions(user.id);
		// Only passkeys a machine can check can ever be pinned, so only they count as missing from it.
		const passkeyIds = new Set(pinnables(await this.store.listPasskeys(user.id)).map((p) => p.id));
		const now = Date.now();
		const byDevice = new Map(views.filter((v) => v.kind === 'own').map((v) => [v.device!.id, v]));
		const keys = await this.store.listSshKeys(user.id);
		const keyByDevice = new Map(keys.map((key) => [key.device_id, key]));
		const linkedOnlyDevices = devices.filter((device) => device.last_connected_at === null && keyByDevice.has(device.id));
		const linkedOnlyIds = new Set(linkedOnlyDevices.map((device) => device.id));
		const ordinaryDevices = devices.filter((device) => !linkedOnlyIds.has(device.id));
		const hostedViews = views.filter((v) => v.kind === 'hosted');
		const linksByMachine = new Map<string, LinkedComputerView[]>();
		const linksByDevice = new Map<string, LinkedComputerView[]>();
		for (const view of hostedViews) {
			const links = await this.linkedComputers(user.id, view.hosted!);
			linksByMachine.set(view.hosted!.id, links);
			for (const link of links) linksByDevice.set(link.device.id, [...(linksByDevice.get(link.device.id) ?? []), link]);
		}
		// One card per physical computer: a Firstmate link paired as "<name> (Firstmate)" shows in the card
		// of the computer paired as "<name>", as its second role. Display only: each identity keeps its
		// own trust, status and removal.
		const linkedFor = new Map<string, Device>();
		for (const linked of linkedOnlyDevices) {
			const twin = ordinaryDevices.find((d) => d.name !== linked.name && computerBaseName(d.name).toLowerCase() === computerBaseName(linked.name).toLowerCase() && !linkedFor.has(d.id));
			if (twin) linkedFor.set(twin.id, linked);
		}
		const grouped = new Set([...linkedFor.values()].map((d) => d.id));
		const cards = ordinaryDevices.map((d) => {
			const link = this.hub.link(d.id);
			const online = !!link;
			const mine = sessions.filter((s) => s.device_id === d.id);
			const firstmate = linkedFor.get(d.id);
			// Connected to its fleet with remotes stopped (protocol.md §4, `serve`): there, but nothing to open.
			const status = html`<span class="dot ${online ? 'online' : ''}" data-status>${online ? 'Online' : this.hub.connected(d.id) ? 'Remotes off' : 'Offline'}</span>`;
			return html`<article class="surface machine" data-device="${d.id}">
				<div class="machine-head">
					<div class="who-row">${avatar(d.name)}<div><h2>${d.name}</h2><p class="meta">${d.platform || 'Your machine'}</p></div></div>
					${firstmate ? html`<span class="role-chip">${BRAND.app} · Firstmate link</span>` : status}
				</div>
				${firstmate ? html`<section class="machine-role" data-role="wheelhouse"><div class="role-head"><h3>${BRAND.app}</h3>${status}</div><p class="small">Opens this computer's ${BRAND.app} from anywhere, through ${this.config.rpName}.</p>` : ''}
				<dl class="facts">
					<div><dt>${BRAND.app}</dt><dd>${d.agent_version || '—'}</dd></div>
					<div><dt>${online ? 'Connected' : 'Last seen'}</dt><dd>${ago(online ? d.last_connected_at : d.last_seen_at, now)}</dd></div>
					<div><dt>Fingerprint</dt><dd class="mono">${d.fingerprint}</dd></div>
					${this.addressFact(d)}
					${link ? html`<div><dt>Sessions</dt><dd data-checks>${sessionChecks(link)}</dd></div>` : ''}
				</dl>
				${link?.verifiesSessions ? pinsStatus(d, link, passkeyIds) : ''}
				${mine.length ? html`<p class="small">${mine.length} open session${mine.length > 1 ? 's' : ''}, the latest opened ${ago(mine[mine.length - 1]!.created_at, now)}.</p>` : ''}
				${onIt(byDevice.get(d.id)!, mates)}
				<div class="actions">
					${this.openForm(c, d, link)}
					${mine.length ? html`<form method="post" action="/machines/${d.id}/end"><button>End sessions</button></form>` : ''}
					<details class="more"><summary>More</summary>
						<form method="post" action="/machines/${d.id}/rename" class="inline"><input name="name" value="${d.name}" maxlength="60" aria-label="Machine name"><button>Rename</button></form>
						<form method="post" action="/machines/${d.id}/remove" data-confirm="${firstmate ? `Remove ${BRAND.app} access for ${d.name}? Its connector is disconnected at once and has to pair again. Its Firstmate link stays.` : `Remove ${d.name}? Its connector is disconnected at once and has to pair again, and it leaves every fleet it is in.`}"><button class="danger">${firstmate ? `Remove ${BRAND.app} access` : 'Remove machine'}</button></form>
					</details>
				</div>
				${firstmate ? html`</section>${firstmateLinkRole(firstmate, keyByDevice.get(firstmate.id)!, linksByDevice.get(firstmate.id) ?? [], mates, true)}` : ''}
				<p class="error" data-error hidden></p>
			</article>`;
		});
		const linkedCards = linkedOnlyDevices.filter((device) => !grouped.has(device.id)).map((device) => linkedComputerCard(device, keyByDevice.get(device.id)!, linksByDevice.get(device.id) ?? [], mates));
		const hostedCards = hostedViews.map((v) => hostedCard(v, mates, this.hostedOpen(c, v), this.stepupMode(c), linksByMachine.get(v.hosted!.id) ?? []));
		const spend = await this.personalSpend(user.id);
		const [firstmateOff, mateOff] = [await this.cloudOff(c, 'first'), await this.cloudOff(c, 'room')];
		// Which fleets each machine is in lives on Your machines, where fleets are open (docs/design.md, "Machines as grants").
		const grants = this.fleetRoutes && !this.heldBack(user).has('teams') ? html`<a class="button" href="/account/machines" data-your-machines-link>${icon('fleet', 16)} Fleets</a>` : '';
		// Hosted machines coming soon to this user, with none made for them: their own computers lead.
		const soon = !!firstmateOff?.soon && !hostedViews.length;
		const hostedSection =
			this.hosted.enabled || hostedViews.length
				? html`<p class="section-label">Hosted by ${this.config.rpName}</p>
					${spend ? spendNotice(spend) : ''}
					${hostedViews.length
						? html`<div class="machines">${hostedCards}</div>`
						: html`<section class="surface empty"><p>No hosted machines yet. ${firstmateOff ? (firstmateOff.soon ? SOON : firstmateOff.text) : html`<a href="/launch">Launch one</a> to keep a Firstmate working while your laptop sleeps.`}</p></section>`}`
				: '';
		this.page(
			c,
			'Machines',
			html`<div class="page-head"><div><h1>Your <em>machines</em></h1>
				<p class="lede">${soon
					? html`Every computer of yours running ${BRAND.app}, paired through the connector. Open one to use its ${BRAND.app} from here, from any browser or your phone.`
					: html`Every machine your Firstmates run on: your own, paired through the connector, and the ones we host for you. Open one to use its ${BRAND.app} from here.`}</p></div>
				<div class="actions">${grants}${mateOff ? '' : html`<a class="button" href="/mates/new">${icon('mates', 16)} New second mate</a>`}${soon ? html`<a class="button" href="/machines/new">${icon('add', 16)} Add to fleet</a><a class="button primary" href="/pair">${icon('link', 16)} Pair a machine</a>` : html`<a class="button primary" href="/machines/new">${icon('add', 16)} Add to fleet</a>`}</div></div>
			<aside class="install-hint" data-install-hint hidden>
				<img src="/static/app-icon.svg" alt="" width="40" height="40">
				<div class="install-text">
					<strong>Put ${this.config.rpName} on your home screen</strong>
					<p data-install-when="ios" hidden>Tap <b>Share</b>, then <b>Add to Home Screen</b>. It opens straight to your machines.</p>
					<p data-install-when="prompt" hidden>Install the app to open your machines in one tap.</p>
				</div>
				<div class="install-actions">
					<button class="primary" data-install-when="prompt" data-install hidden>Install</button>
					<button class="link" data-install-dismiss>Not now</button>
				</div>
			</aside>
			${views.length ? statsStrip(views, mates) : ''}
			${soon ? '' : hostedSection}
			<p class="section-label">Your own computers</p>
			${ordinaryDevices.length || linkedOnlyDevices.length
				? html`<div class="machines">${cards}${linkedCards}</div>`
				: html`<section class="surface empty"><h2>No machines yet</h2><p>Pair the machine running ${BRAND.app}: start the connector there, then type the code it shows on <a href="/pair">Pair a machine</a>. <a href="/local">Show me how</a>.</p></section>`}
			${soon ? hostedSection : ''}
			<form method="post" action="/signout-all" class="footer-form" data-confirm="Sign out on every device and end every open session?"><button class="link">Sign out everywhere</button></form>`,
			{ active: 'machines' }
		);
	}

	/** A machine's own address, to bookmark: it opens there, signing in itself (protocol.md §12.1). */
	private addressFact(d: Device): Html | '' {
		const address = this.machineAddress(d);
		return address ? html`<div><dt>Address</dt><dd class="mono"><a href="${address}/" data-machine-address>${new URL(address).host}</a></dd></div>` : '';
	}

	/** Someone's personal fleet against its monthly spend cap, where this gateway hosts machines. */
	private async personalSpend(userId: string): Promise<FleetSpend | undefined> {
		if (!this.hosted.enabled) return undefined;
		return this.hosted.fleetSpend((await this.store.personalOrg(userId)).id);
	}

	private async machinesStatus(c: Ctx) {
		const devices = await this.store.listDevices(c.auth!.user.id);
		this.json(c, 200, { devices: devices.map((d) => ({ id: d.id, online: this.hub.isOnline(d.id), ...(!this.hub.isOnline(d.id) && this.hub.connected(d.id) ? { remotesOff: true } : {}) })) });
	}

	private async machineAction(c: Ctx, id: string, action: string, body: Record<string, unknown>) {
		const { user, session } = c.auth!;
		const device = await this.store.getDevice(id);
		if (!device || device.user_id !== user.id || device.revoked_at) return this.message(c, 404, 'Not found', 'That machine is not in your account.');
		if (action === 'open') {
			const { remotes } = await this.entitlements.personal(user.id);
			if (!remotes.on) return this.message(c, 403, 'Remotes unavailable', 'Remotes are disabled for this fleet.');
			if (device.sealed_origin_at) return this.openOrigin(c, device, body);
			// A machine that checks sessions itself needs this one signed for it (protocol.md §6.6).
			const link = this.hub.link(device.id);
			if (link?.verifiesSessions) {
				return this.page(
					c,
					'Confirm it is you',
					html`<section class="card">
						<h1>Confirm it is you</h1>
						<p>${device.name} checks every session itself. Sign this one with your passkey to open it.</p>
						${this.openForm(c, device, link)}
						<p class="error" data-error hidden></p>
						<p><a href="/machines">Cancel</a></p>
					</section>`,
					{ narrow: true, status: 401 }
				);
			}
			if (!(await this.stepup(c, body, `open ${device.name}`))) return;
			if (!this.hub.isOnline(device.id)) {
				if (this.hub.connected(device.id)) return this.message(c, 409, 'Remotes off', `${device.name} is connected but not serving remotes. Start Remotes in its ${BRAND.app} first.`);
				return this.message(c, 409, 'Machine offline', `${device.name} is not connected right now.`);
			}
			if (!fits(remotes.limits.relay_sessions, await this.store.countLiveRelaySessions(user.id))) {
				return this.message(c, 429, 'Too many sessions', 'End a session on My machines first.');
			}
			const relaySession = await this.store.createRelaySession({ userId: user.id, deviceId: device.id, controlSession: session, ip: c.ip, userAgent: String(c.req.headers['user-agent'] ?? '') });
			this.usageMetrics?.relaySessionOpened();
			await this.store.audit('relay.opened', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { session: relaySession.id, userAgent: relaySession.user_agent } });
			await this.markOpened(user.id, device.id);
			await this.endReplaced(c, device, body.replaces);
			const enter = new URL(this.relay.mintTicket(relaySession, 0, safeNext(body.next)));
			// In the installed app the machine opens in the app's own frame; the ticket rides in the
			// fragment, which the browser never sends to the control plane (design.md, "Installed app").
			if (body.view === 'app') return this.redirect(c, `/app/${relaySession.label}#${enter.search.slice(1)}`);
			return this.redirect(c, enter.href);
		}
		if (action === 'end') {
			await this.relay.endSessions({ deviceId: device.id, userId: user.id }, 'ended_by_user', c.ip);
			return this.redirect(c, '/machines');
		}
		if (action === 'rename') {
			const name = String(body.name ?? '').trim().slice(0, 60);
			if (name) {
				await this.store.renameDevice(user.id, device.id, name);
				await this.store.audit('device.renamed', { userId: user.id, deviceId: device.id, ip: c.ip });
			}
			return this.redirect(c, '/machines');
		}
		// remove
		await this.store.revokeDevice(device.id);
		this.hub.revoke(device.id);
		try {
			for (const serial of await this.mtlsAuthority?.revokeDevice(device.id) ?? []) this.revokeMtls(serial);
		} finally {
			try {
				await this.relay.endSessions({ deviceId: device.id }, 'device_revoked', c.ip);
			} finally {
				await this.mateLink?.deviceRevoked(device.id, user.id);
				await this.store.retireMatesOf(user.id, `device:${device.id}`);
			}
		}
		await this.store.audit('device.revoked', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { by: 'user' } });
		this.redirect(c, '/machines');
	}

	/**
	 * Open on a machine with a sealed origin (protocol.md §12.5, §12.7): no relay session and no
	 * passkey here, since the machine signs the user in on its own origin, the one prompt. The browser
	 * goes there with a top-level navigation, or into the installed app's frame (§12.6).
	 */
	private async openOrigin(c: Ctx, device: Device, body: Record<string, unknown>) {
		const { user } = c.auth!;
		const { 'remotes.sealed': sealed } = await this.entitlements.personal(user.id);
		if (!sealed.on) return this.message(c, 403, 'Sealed remotes unavailable', `${device.name} opens only on its own encrypted address, and this fleet's plan doesn't include that.`);
		const origin = this.machineAddress(device);
		if (!origin) return this.message(c, 409, 'Opens on its own address', `${sealedOriginRefusal(device)} This gateway doesn't route browsers to machines' own addresses.`);
		if (!this.hub.originLink(device.machine_label!)) {
			if (this.hub.link(device.id)) return this.message(c, 409, 'Own address off', `${device.name} is connected but doesn't serve its own address. Turn its sealed origin back on in its ${BRAND.app}.`);
			if (this.hub.connected(device.id)) return this.message(c, 409, 'Remotes off', `${device.name} is connected but not serving remotes. Start Remotes in its ${BRAND.app} first.`);
			return this.message(c, 409, 'Machine offline', `${device.name} is not connected right now.`);
		}
		const next = safeNext(body.next);
		await this.store.audit('origin.opened', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { view: body.view === 'app' ? 'app' : 'page' } });
		await this.markOpened(user.id, device.id);
		if (body.view === 'app') return this.redirect(c, `/app/m/${device.machine_label}${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`);
		return this.redirect(c, `${origin}${next}`);
	}

	/** A machine's own app origin, once it has one and this gateway routes browsers to it (protocol.md §12.1). */
	private machineAddress(d: Device): string | undefined {
		return d.sealed_origin_at && d.machine_label && this.machineOrigins ? this.machineOrigins.origin(d.machine_label) : undefined;
	}

	/** Sign in again opened a new session in place of the one at `label` (resume): that one ends, if it hadn't. */
	private async endReplaced(c: Ctx, device: Device, label: unknown) {
		if (typeof label !== 'string' || !/^[a-z2-7]{20}$/.test(label)) return;
		const old = await this.store.getRelaySessionByLabel(label);
		if (old && !old.ended_at && old.device_id === device.id) await this.relay.endSessions({ id: old.id, userId: c.auth!.user.id }, 'replaced', c.ip);
	}

	/**
	 * Open: a plain step-up form, or one that signs the session for a machine that checks it. `next`
	 * is where on the machine it opens (its setup, or the chat with a message ready to send). With
	 * `auto` (a machine Open has just woken, or one opening its setup the first time) the page sends
	 * the plain form by itself; signing needs a press (browsers ask for a passkey only on one), so
	 * that form shows Ready instead.
	 */
	private openForm(c: Ctx, d: Device, link: DeviceLink | undefined, opts: { next?: string; label?: string; auto?: boolean; replaces?: string } = {}): Html {
		// A machine with a sealed origin asks for the passkey on its own origin, so Open here asks nothing.
		if (d.sealed_origin_at) {
			return html`<form method="post" action="/machines/${d.id}/open" ${opts.auto ? raw('data-auto-open') : ''}><input type="hidden" name="view" value="">${opts.next ? html`<input type="hidden" name="next" value="${opts.next}">` : ''}<button class="primary" ${link?.origin ? '' : 'disabled'}>${opts.label ?? 'Open'}</button></form>`;
		}
		const fields = html`<input type="hidden" name="stepup" value=""><input type="hidden" name="view" value="">${opts.next ? html`<input type="hidden" name="next" value="${opts.next}">` : ''}${opts.replaces ? html`<input type="hidden" name="replaces" value="${opts.replaces}">` : ''}<button class="primary" ${link ? '' : 'disabled'}>${opts.label ?? 'Open'}</button>`;
		return link?.verifiesSessions
			? html`<form method="post" action="/machines/${d.id}/open" data-sign-session>${opts.auto ? html`<span class="pill tone-good" data-ready>Ready</span> ` : ''}${fields}</form>`
			: html`<form method="post" action="/machines/${d.id}/open" data-stepup-form="${this.stepupMode(c)}" ${opts.auto ? raw('data-auto-open') : ''}>${fields}</form>`;
	}

	/**
	 * The passkey ceremonies a machine checks itself (protocol.md §6.6): `open` signs a new relay
	 * session, `pins` changes the passkeys the machine trusts. `options` asks the machine for its
	 * challenge, `verify` hands it the signature.
	 */
	private async machineSigned(c: Ctx, id: string, what: 'open' | 'pins', step: 'options' | 'verify', body: Record<string, unknown>) {
		const { user, session } = c.auth!;
		const device = await this.store.getDevice(id);
		if (!device || device.user_id !== user.id || device.revoked_at) return this.json(c, 404, { error: 'That machine is not in your account.' });
		const link = this.hub.link(device.id);
		if (!link) return this.json(c, 409, { error: `${device.name} is not connected right now.` });
		if (!link.verifiesSessions) {
			return this.json(c, 409, { error: `${device.name} doesn't check sessions itself. Reload the page.`, legacy: true });
		}
		const passkeys = await this.store.listPasskeys(user.id);
		if (what === 'open') {
			if (device.sealed_origin_at) return this.json(c, 409, { error: sealedOriginRefusal(device) });
			const { remotes, 'remotes.sealed': sealed } = await this.entitlements.personal(user.id);
			if (!remotes.on || (link.protocol >= 3 && !sealed.on)) return this.json(c, 403, { error: 'Remotes are disabled for this fleet.' });
			if (!fits(remotes.limits.relay_sessions, await this.store.countLiveRelaySessions(user.id))) {
				return this.json(c, 429, { error: 'Too many sessions. End a session on My machines first.' });
			}
			return step === 'options' ? this.openOptions(c, device, link, passkeys, body) : this.openVerify(c, device, link, session, body);
		}
		return step === 'options' ? this.pinsOptions(c, device, link, passkeys) : this.pinsVerify(c, device, link, passkeys, body);
	}

	private async openOptions(c: Ctx, device: Device, link: DeviceLink, passkeys: Passkey[], body: Record<string, unknown>) {
		// A machine that says `session-bind` takes only a session signed over the client's own session
		// key (§11.2), which a trusted v3 client brings; the gateway can't make one up for it.
		const clientKey = sessionClientKey(link, body);
		if (link.features.includes('session-bind') && !clientKey) {
			return this.json(c, 400, { error: `${device.name} opens only in a Wheelhouse client that seals the session.` });
		}
		const sessionId = crypto.randomUUID();
		const reply = await link.request({ t: 'session.challenge', sessionId }, 'session.challenge', CHALLENGE_WAIT_MS);
		if (!reply || !isChallengeFor(reply.challenge, 'session')) return this.json(c, 502, { error: noChallenge(device, reply) });
		const trusted = new Set(Array.isArray(reply.credentials) ? pinList(reply.credentials) : link.pins);
		const allow = passkeys.filter((p) => trusted.has(p.id));
		if (!allow.length) {
			return this.json(c, 409, { error: `${device.name} trusts none of the passkeys on your account. Pair it again from the machine to trust your current ones.` });
		}
		// The client checks that what it signs binds its key, from the machine's own `challenge`.
		const challenge = clientKey ? sessionBindingChallenge(reply.challenge, clientKey) : reply.challenge;
		const { ceremonyId, options } = await this.passkeys.authenticationOptions(openCeremony(c.auth!.session, device, sessionId, clientKey), allow, challenge);
		this.json(c, 200, { ceremonyId, sessionId, options, ...(clientKey ? { challenge: reply.challenge } : {}) });
	}

	private async openVerify(c: Ctx, device: Device, link: DeviceLink, session: Session, body: Record<string, unknown>) {
		const { user } = c.auth!;
		const sessionId = String(body.sessionId ?? '');
		if (!UUID.test(sessionId)) return this.json(c, 400, { error: 'That session could not be opened.' });
		const clientKey = sessionClientKey(link, body);
		// The gateway checks the passkey too: it must be one of this user's, signing just now.
		const signer = await this.passkeys.verifyAuthentication(body.ceremonyId, body.response, openCeremony(session, device, sessionId, clientKey));
		if (!signer || signer.id !== user.id) return this.json(c, 400, { error: 'That passkey could not be verified.' });
		await this.store.markStepup(session.id);
		const reply = await link.request({ t: 'session.verify', sessionId, assertion: body.response, ...(clientKey ? { clientKey } : {}) }, 'session.verified', VERIFY_WAIT_MS);
		if (reply?.ok !== true) {
			const reason = refusal(reply);
			await this.store.audit('relay.refused', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { session: sessionId, reason } });
			return this.json(c, 403, { error: `${device.name} refused the session (${reason}).` });
		}
		const relaySession = await this.store.createRelaySession({ id: sessionId, userId: user.id, deviceId: device.id, controlSession: session, ip: c.ip, userAgent: String(c.req.headers['user-agent'] ?? '') });
		this.usageMetrics?.relaySessionOpened();
		await this.store.audit('relay.opened', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { session: relaySession.id, userAgent: relaySession.user_agent, verified: true } });
		await this.markOpened(user.id, device.id);
		await this.endReplaced(c, device, body.replaces);
		const enter = new URL(this.relay.mintTicket(relaySession, 0, safeNext(body.next)));
		this.json(c, 200, { ok: true, next: body.view === 'app' ? `/app/${relaySession.label}#${enter.search.slice(1)}` : enter.href });
	}

	private async pinsOptions(c: Ctx, device: Device, link: DeviceLink, passkeys: Passkey[]) {
		const ref = crypto.randomUUID();
		const reply = await link.request({ t: 'pins.challenge', ref }, 'pins.challenge', CHALLENGE_WAIT_MS);
		if (!reply || !isChallengeFor(reply.challenge, 'pins')) return this.json(c, 502, { error: noChallenge(device, reply) });
		// Only a passkey the machine already trusts can change what it trusts, even one since removed
		// from this account: the machine checks that signature, not the gateway.
		const known = new Map(passkeys.map((p) => [p.id, p]));
		const trusted = Array.isArray(reply.credentials) ? pinList(reply.credentials) : link.pins;
		const allow = trusted.map((id) => known.get(id) ?? ({ id, transports: '' } as Passkey));
		// A connector that says `pins-add` takes a change signed over the list itself at once, when it only adds passkeys.
		const challenge = link.features.includes('pins-add') ? pinsListChallenge(reply.challenge, pinnables(passkeys)) : reply.challenge;
		this.json(c, 200, { ref, options: await this.passkeys.optionsFor(challenge, allow) });
	}

	private async pinsVerify(c: Ctx, device: Device, link: DeviceLink, passkeys: Passkey[], body: Record<string, unknown>) {
		const { user } = c.auth!;
		const ref = String(body.ref ?? '');
		if (!UUID.test(ref)) return this.json(c, 400, { error: 'That update could not be made.' });
		const pins = pinnables(passkeys);
		if (!pins.length) return this.json(c, 409, { error: 'Your account has no passkey a machine can trust.' });
		const reply = await link.request({ t: 'pins.update', ref, passkeys: pins, assertion: body.response }, 'pins.updated', VERIFY_WAIT_MS);
		if (reply?.ok !== true) {
			const reason = refusal(reply);
			await this.store.audit('device.pins_refused', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { reason } });
			return this.json(c, 403, { error: `${device.name} kept the passkeys it trusts (${reason}).` });
		}
		if (reply.pending === false) {
			link.pins = pinList(reply.pins);
			link.pendingPins = undefined;
			link.pinsDecision = { approved: true, reason: 'signed', at: Date.now() };
			await this.store.setHostedPins(device.id, link.pins);
			await this.store.audit('device.pins_updated', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { passkeys: link.pins.length, by: 'signature' } });
			// A hosted machine may now take the mate list it refused.
			const hosted = await this.store.getHostedByDevice(device.id);
			if (hosted) await this.hosted.deliverSsh(hosted);
			return this.json(c, 200, { ok: true, next: '/machines' });
		}
		// The machine holds the change until the user approves it there, and says so with pins.decided.
		link.pendingPins = { ref, at: Date.now() };
		link.pinsDecision = undefined;
		await this.store.audit('device.pins_pending', { userId: user.id, deviceId: device.id, ip: c.ip, detail: { passkeys: pins.length } });
		this.json(c, 200, { ok: true, pending: true, next: '/machines' });
	}

	/**
	 * A live relay session of this user's, full screen in the installed app. One of theirs that has
	 * ended comes back through Sign in again.
	 */
	private async appFrame(c: Ctx, label: string) {
		const session = (await this.store.listLiveRelaySessions(c.auth!.user.id)).find((s) => s.label === label);
		if (!session) {
			const old = await this.store.getRelaySessionByLabel(label);
			return this.redirect(c, old?.user_id === c.auth!.user.id ? `/resume/${label}` : '/machines');
		}
		const device = await this.store.getDevice(session.device_id);
		const origin = relayOrigin(this.config, label);
		c.res.writeHead(
			200,
			this.headers({
				'content-type': 'text/html; charset=utf-8',
				// Only this session's relay host may be framed. The page needs the microphone itself to
				// delegate it, so it goes to the page and that relay host, no one else.
				'content-security-policy': [...this.cspDirectives, `frame-src ${origin}`].join('; '),
				'permissions-policy': `camera=(), microphone=(self "${origin}"), geolocation=()`
			})
		);
		c.res.end(appFramePage({ title: device?.name ?? 'Machine', origin, brandName: this.config.rpName }));
	}

	/**
	 * One of this user's machines with a sealed origin, full screen in the installed app (protocol.md
	 * §12.6): only its app origin may be framed, and the passkey prompt it signs in with is delegated
	 * to that origin alone.
	 */
	private async appOriginFrame(c: Ctx, label: string, next: string) {
		const device = (await this.store.listDevices(c.auth!.user.id)).find((d) => d.machine_label === label);
		const origin = device && this.machineAddress(device);
		if (!device || !origin) return this.redirect(c, '/machines');
		c.res.writeHead(
			200,
			this.headers({
				'content-type': 'text/html; charset=utf-8',
				'content-security-policy': [...this.cspDirectives, `frame-src ${origin}`].join('; '),
				'permissions-policy': `camera=(), microphone=(self "${origin}"), geolocation=(), publickey-credentials-get=(self "${origin}")`
			})
		);
		c.res.end(appFramePage({ title: device.name, origin, brandName: this.config.rpName, src: `${origin}${next}`, signIn: true }));
	}

	/**
	 * Sign in again (design.md, "Coming back to a session"): opens the machine of one of this user's
	 * relay sessions again, as Open does, and enters the new session at `next`, the page the old one
	 * was on. It asks for the passkey as Open does; with a fresh step-up and a machine that doesn't
	 * sign sessions, it goes straight on. The session it replaces ends once the new one opens.
	 */
	private async resume(c: Ctx, label: string, next: string) {
		const { user } = c.auth!;
		const old = await this.store.getRelaySessionByLabel(label);
		const device = old?.user_id === user.id ? await this.store.getDevice(old.device_id) : undefined;
		if (!device || device.user_id !== user.id || device.revoked_at) return this.redirect(c, '/machines');
		const link = this.hub.link(device.id);
		if (!link) {
			return this.message(c, 409, 'Machine offline', html`${device.name} is not connected right now. <a href="${c.url.pathname + c.url.search}">Try again</a> once it is back.`);
		}
		// A page another site sent here never opens by itself.
		const auto = c.req.headers['sec-fetch-site'] !== 'cross-site';
		this.page(
			c,
			'Sign in again',
			html`<section class="card">
				<h1>Sign in again</h1>
				<p>Your session on ${device.name} has ended. Confirm it is you to go straight back to where you were.</p>
				${this.openForm(c, device, link, { next, label: 'Sign in again', auto, replaces: label })}
				<p class="error" data-error hidden></p>
				<p><a href="/machines">My machines</a></p>
			</section>`,
			{ narrow: true }
		);
	}

	// ---- onboarding ----

	/** A new account: no machine yet, hosted or its own. It starts on the chooser, not on Machines. */
	/**
	 * Where signing in lands: their fleet's comms (docs/design.md, "Fleetyard opens on your fleet"); where
	 * fleets are held back as coming soon, their machines, or /start for someone with none yet.
	 */
	private async landing(c: Ctx, last?: string): Promise<string> {
		const user = c.auth!.user;
		// Fleetyard v1 opens on Fleets, where it is on for them.
		if (this.v1) return (await this.v1.on(user.id, 'fleets')) && this.fleetRoutes ? '/fleets' : '/account';
		if (this.fleetRoutes && !this.heldBack(user).has('teams')) return this.fleetRoutes.landing(user.id, last);
		return (await this.isNew(user.id)) ? '/start' : '/machines';
	}

	private async isNew(userId: string): Promise<boolean> {
		return (await this.store.countHosted(userId)) === 0 && (await this.store.listDevices(userId)).length === 0;
	}

	/** Why this user can't launch a hosted machine with this crew (coming soon, or not on this gateway), or undefined when they can. */
	private async cloudOff(c: Ctx, crew: Crew): Promise<CloudOff | undefined> {
		return cloudOff({ hostedOn: this.hosted.enabled, canLaunch: await this.hosted.canCreate(c.auth!.user, crew), managed: this.config.deploymentMode === 'managed' });
	}

	/** The page in place of one that launches a hosted machine this user can't launch. */
	private cloudOffMessage(c: Ctx, off: CloudOff) {
		const status = this.hosted.enabled ? 403 : 404;
		if (off.soon) return this.message(c, status, 'Coming soon', html`${HOSTED_SOON} <a href="/local">Use your own computer</a> meanwhile: pair it here and reach its ${BRAND.app} from anywhere.`);
		this.message(c, status, 'Not available', html`${off.text} <a href="/local">Use your own computer</a>`);
	}

	private async launchNew(c: Ctx, error?: string, values?: Record<string, string>) {
		const off = await this.cloudOff(c, 'first');
		if (off) return this.cloudOffMessage(c, off);
		const n = (await this.store.countHosted(c.auth!.user.id)) + 1;
		this.page(c, 'Launch a Firstmate', launchPage({ name: `cloud-${n}`, brandName: this.config.rpName, region: this.hosted.region, stepup: this.stepupMode(c), requestId: crypto.randomUUID(), error, values }), { active: 'add', status: error ? 400 : 200 });
	}

	/** The first open of a hosted machine: until then its Open goes to its setup. */
	private async markOpened(userId: string, deviceId: string) {
		const m = (await this.store.listHosted(userId)).find((h) => h.device_id === deviceId);
		if (m && !m.opened_at) await this.store.updateHosted(m.id, { opened_at: Date.now() });
	}

	/** A machine launched with setup answers that has never been opened: its Open goes to its setup. */
	private firstSetup(v: MachineView): boolean {
		return !!v.hosted?.agent && !v.hosted.opened_at;
	}

	/**
	 * A hosted machine's Open: to its setup the first time, when it was launched with answers. On its
	 * own page (`auto`), that first open happens by itself once the machine is ready, so launching
	 * lands in its setup without another click; the button stays for when it can't (a passkey
	 * prompt the browser won't show unasked).
	 */
	private hostedOpen(c: Ctx, v: MachineView, auto = false): Html | '' {
		if (!v.reachable || !v.device) return '';
		const setup = this.firstSetup(v);
		return this.openForm(c, v.device, this.hub.link(v.device.id), { ...(setup ? { next: '/setup', label: 'Open setup' } : {}), auto });
	}

	// ---- hosted machines ----

	private async hostedCreate(c: Ctx, body: Record<string, unknown>) {
		const { user } = c.auth!;
		// Neither crew: a hosted machine of any kind is coming soon (or not here), so it says what a Firstmate's would.
		if (!(await this.hosted.canCreate(user))) return this.cloudOffMessage(c, (await this.cloudOff(c, 'first'))!);
		const again = (error: string) => this.launchNew(c, error, Object.fromEntries(['name', 'size', 'agent', 'pay'].map((k) => [k, String(body[k] ?? '')])));
		const input = Hosted.check(body, this.hosted.region);
		if (typeof input === 'string') return again(input);
		const crewOff = await this.cloudOff(c, input.crew);
		if (crewOff) return this.cloudOffMessage(c, crewOff);
		if (!(await this.stepup(c, body, `create ${input.name}`))) return;
		let m: HostedMachine;
		try {
			m = await this.hosted.create(user, input, typeof body.requestId === 'string' ? body.requestId : crypto.randomUUID());
		} catch (err) {
			if (err instanceof HostedError) return again(err.message);
			throw err;
		}
		await this.store.audit('hosted.created', { userId: user.id, ip: c.ip, detail: { machine: m.name, size: m.size, region: m.region, plan: m.plan, agent: m.agent, auth: m.auth } });
		// No GitHub token a machine can use (their first machine, or deleting their last one revoked
		// it): fetch one on the way to its page. GitHub asks once for the scopes a machine adds to
		// sign-in's, and sends an app the user already authorized for them straight back.
		const page = `/hosted/${m.id}`;
		this.redirect(c, this.github && !(await this.hosted.hasGithub(user.id)) ? `/auth/github?next=${encodeURIComponent(page)}&for=machines` : page);
	}

	/** Whether a hosted machine's current device opens on its own origin (protocol.md §12.7). */
	private async sealedOrigin(m: HostedMachine): Promise<boolean> {
		return !!m.device_id && !!(await this.store.getDevice(m.device_id))?.sealed_origin_at;
	}

	/** One of this user's hosted machines, or a 404 page. */
	private async ownHosted(c: Ctx, id: string): Promise<HostedMachine | undefined> {
		const m = await this.store.getHosted(id);
		if (m && m.user_id === c.auth!.user.id && m.state !== 'deleted') return m;
		this.message(c, 404, 'Not found', 'That machine is not in your account.');
		return undefined;
	}

	private async hostedShow(c: Ctx, id: string) {
		if (!(await this.ownHosted(c, id))) return;
		const { views, mates } = await this.fleet(c.auth!.user.id);
		const v = views.find((x) => x.ref === `hosted:${id}`);
		if (!v) return this.redirect(c, '/machines');
		v.opening = c.url.searchParams.get('open') === '1';
		v.github = await this.hosted.githubOn(v.hosted!);
		const hostedMachine = v.hosted!;
		const registeredHomes = new Set(mates.filter((mate) => mate.machine_ref === v.ref && mate.home).map((mate) => mate.home));
		const reportedHomes = hostedMachine.device_id ? this.hub.link(hostedMachine.device_id)?.activity?.homes ?? [] : [];
		const ownHome = v.firstmate ? 'firstmate' : '';
		const unknownHomes = reportedHomes.filter((home) => home.name !== ownHome && !registeredHomes.has(home.name));
		const links = await this.linkedComputers(c.auth!.user.id, hostedMachine);
		this.page(c, v.name, hostedPage(v, mates, this.hostedOpen(c, v, v.opening || this.firstSetup(v)), this.stepupMode(c), this.config.rpName, links, unknownHomes), { active: 'machines' });
	}

	/** Each hosted machine's state, for pages watching one come up. */
	private async hostedStatus(c: Ctx) {
		const rows = await Promise.all((await this.store.listHosted(c.auth!.user.id)).map((m) => this.hosted.refresh(m)));
		this.json(c, 200, {
			machines: rows.map((m) => {
				const reachable = this.hosted.isReachable(m);
				const phase = m.state === 'provisioning' ? 'provisioning' : reachable ? 'reachable' : ['running', 'starting'].includes(m.state) ? 'connecting' : m.state;
				return { id: m.id, state: m.state, phase, reachable, moving: MOVING.includes(m.state) };
			})
		});
	}

	private async hostedAction(c: Ctx, id: string, action: string, body: Record<string, unknown>) {
		const { user } = c.auth!;
		let m = await this.ownHosted(c, id);
		if (!m) return;
		const audit = (kind: string, detail: Record<string, unknown> = {}) =>
			this.store.audit(kind, { userId: user.id, deviceId: m!.device_id, ip: c.ip, detail: { machine: m!.name, ...detail } });
		try {
			switch (action) {
				case 'wake':
					// Open on a stopped machine: confirm now, while someone is at the button, so a
					// plain machine opens once it is back with no second prompt. One with a sealed
					// origin asks on its own origin instead (protocol.md §12.5).
					if (!(await this.sealedOrigin(m)) && !(await this.stepup(c, body, `open ${m.name}`))) return;
					m = await this.hosted.start(m);
					await audit('hosted.started', { by: 'open' });
					break;
				case 'start':
					m = await this.hosted.start(m);
					await audit('hosted.started');
					break;
				case 'stop':
					m = await this.hosted.stop(m, 'user');
					await audit('hosted.stopped');
					break;
				case 'keep':
					await this.hosted.keep(m);
					await audit('hosted.kept_running');
					break;
				case 'plan':
					if (!isPlan(body.plan)) break;
					if (!(await this.stepup(c, body, `change how ${m.name} keeps running`))) return;
					await this.hosted.setPlan(m, body.plan);
					await audit('hosted.plan_changed', { plan: body.plan });
					break;
				case 'resize':
					if (!isSize(body.size)) break;
					await this.hosted.resize(m, body.size);
					await audit('hosted.resized', { size: body.size });
					break;
				case 'delete':
					if (String(body.confirm ?? '').trim() !== m.name) {
						return this.message(c, 400, 'Not deleted', html`Type the machine's name exactly to delete it. <a href="/hosted/${m.id}">Back</a>`);
					}
					if (!(await this.stepup(c, body, `delete ${m.name}`))) return;
					await this.hosted.remove(m);
					await audit('hosted.deleted');
					return this.redirect(c, '/machines');
			}
		} catch (err) {
			if (err instanceof HostedError) return this.message(c, 409, 'Not done', html`${err.message} <a href="/hosted/${m.id}">Back</a>`);
			throw err;
		}
		// Open woke it: its page follows it up and opens it once it is reachable.
		this.redirect(c, action === 'wake' ? `/hosted/${m.id}?open=1` : (refererPath(c.req) ?? `/hosted/${m.id}`));
	}

	// ---- mates ----

	private async mateNew(c: Ctx, opts: { parent?: string; error?: string; values?: Record<string, string>; requestId?: string }) {
		const off = await this.cloudOff(c, 'room');
		if (off) return this.cloudOffMessage(c, off);
		const { views } = await this.fleet(c.auth!.user.id);
		this.page(c, 'New second mate', mateNewPage(views, { ...opts, region: this.hosted.region }), { active: 'mates', status: opts.error ? 400 : 200 });
	}

	/**
	 * A new second mate always gets a new machine of its own (hosted/mate-launch.ts): this records the
	 * launch, and its page asks for the passkey that launches it.
	 */
	private async mateCreate(c: Ctx, body: Record<string, unknown>) {
		const { user } = c.auth!;
		const off = await this.cloudOff(c, 'room');
		if (off) return this.cloudOffMessage(c, off);
		const values = Object.fromEntries(['name', 'charter', 'projects', 'size', 'region'].map((k) => [k, String(body[k] ?? '').slice(0, 1000)]));
		const parent = String(body.parent ?? '');
		const requestId = typeof body.requestId === 'string' && LAUNCH_REQUEST_ID.test(body.requestId) ? body.requestId : crypto.randomUUID();
		const again = (error: string) => this.mateNew(c, { parent, error, values, requestId });
		const ask = checkMateAsk(body, this.hosted.region);
		if (typeof ask === 'string') return again(ask);
		const { views } = await this.fleet(user.id);
		const on = views.find((v) => v.ref === parent && v.firstmate);
		if (!on || (on.hosted && ['deleting', 'failed'].includes(on.hosted.state))) return again('Pick the Firstmate it works for.');
		// A Firstmate on a computer of the owner's reaches the new machine with that computer's mate key, if it offered one.
		const key = on.kind === 'own' && on.device ? (await this.store.listSshKeys(user.id)).find((k) => k.device_id === on.device!.id) : undefined;
		let launch;
		try {
			const before = await this.store.getMateLaunchByRequest(user.id, requestId);
			launch = await this.mateLaunches.ask(user, { ...ask, parentRef: parent, deviceId: null, sshKeyId: key?.id ?? null }, requestId);
			if (!before) await this.store.audit('mate.launch_asked', { userId: user.id, ip: c.ip, detail: { name: launch.name, size: launch.size, region: launch.region, for: on.name } });
		} catch (err) {
			if (err instanceof HostedError) return again(err.message);
			throw err;
		}
		this.redirect(c, `/mates/launch/${launch.id}`);
	}

	/** A mate launch's own page: its passkey approval while it waits, its Firstmate's request once launched. */
	private async mateLaunchShow(c: Ctx, id: string) {
		const { user } = c.auth!;
		const l = await this.store.getMateLaunch(id, user.id);
		if (!l) return this.message(c, 404, 'Not found', 'That second mate launch is not in your account.');
		if (l.state === 'launched' && l.mate_id) return this.redirect(c, `/mates/${l.mate_id}/hand`);
		if (l.state === 'launched') return this.redirect(c, '/mates');
		if (l.state === 'launching') return this.message(c, 202, 'Launching', html`${l.name}'s machine is being launched. <a href="/mates/launch/${l.id}">Reload</a> in a moment.`);
		if (l.state === 'failed') return this.message(c, 409, 'Not launched', html`${l.message ?? 'Its machine could not be created.'} <a href="/mates/new">Ask again</a>`);
		const { views } = await this.fleet(user.id);
		const parentName = views.find((v) => v.ref === l.parent_ref)?.name ?? 'a computer';
		const computer = await this.launchComputer(user.id, l.ssh_key_id);
		this.page(c, `Launch ${l.name}`, mateLaunchPage(l, parentName, computer && { name: computer.device.name, code: sshShortCode(computer.key.public_key) }, l.expires_at <= this.store.now()), { active: 'mates', narrow: true });
	}

	/** The computer, and its live mate key, that a launch's first mate list lets in. */
	private async launchComputer(userId: string, keyId: string | null) {
		const key = keyId ? await this.store.getSshKey(userId, keyId) : undefined;
		const device = key && !key.revoked_at ? await this.store.getDevice(key.device_id) : undefined;
		return key && device && !device.revoked_at && device.user_id === userId ? { key, device } : undefined;
	}

	/**
	 * Approving a mate launch with a passkey (hosted/mate-launch.ts). `options` asks for a signature over
	 * the new machine's first mate list, naming the computer that asked, or a plain one when no computer
	 * reaches it yet; `verify` launches the machine and keeps that list for it.
	 */
	private async mateLaunchSign(c: Ctx, id: string, step: 'options' | 'verify', body: Record<string, unknown>) {
		const { user, session } = c.auth!;
		const bind = `mate-launch:${session.id}:${id}`;
		const l = await this.store.getMateLaunch(id, user.id);
		if (!l) return this.json(c, 404, { error: 'That second mate launch is not in your account.' });
		if (step === 'options') {
			if (l.state !== 'pending') return this.json(c, 409, { error: 'It was approved already.' });
			if (l.expires_at <= this.store.now()) return this.json(c, 409, { error: 'This request waited too long for your passkey. Ask for the second mate again.' });
			// The new machine pins every passkey of the owner's it can check: any of them may sign its first list.
			const allow = (await this.store.listPasskeys(user.id)).filter((p) => pinnable(p));
			if (!allow.length) return this.json(c, 409, { error: 'Your account has no passkey a machine can check. Add one on Account first.' });
			let content: string | undefined;
			if (l.ssh_key_id) {
				const computer = await this.launchComputer(user.id, l.ssh_key_id);
				if (!computer) return this.json(c, 409, { error: 'The computer that asked for it was removed, or replaced its key. Ask again from it.' });
				const { device, key } = computer;
				content = mateListContent({ machine: l.machine_id, version: 1, computers: [{ id: device.id, name: device.name, key: device.public_key, ssh: key.public_key }] });
			}
			const { ceremonyId, options } = await this.passkeys.authenticationOptions(bind, allow, content ? mateListChallenge(content) : undefined);
			this.launchSignings.set(ceremonyId, { userId: user.id, launchId: l.id, content, allow: allow.map((p) => p.id) });
			while (this.launchSignings.size > 200) this.launchSignings.delete(this.launchSignings.keys().next().value!);
			return this.json(c, 200, { ceremonyId, options });
		}
		const pending = typeof body.ceremonyId === 'string' ? this.launchSignings.get(body.ceremonyId) : undefined;
		if (typeof body.ceremonyId === 'string') this.launchSignings.delete(body.ceremonyId);
		const signer = await this.passkeys.verifyAuthentication(body.ceremonyId, body.response, bind);
		const signedWith = (body.response as { id?: unknown } | undefined)?.id;
		if (!pending || !signer || signer.id !== user.id || pending.userId !== user.id || pending.launchId !== l.id || !pending.allow.includes(String(signedWith))) {
			return this.json(c, 401, { error: 'Your passkey did not approve it. Try again.' });
		}
		await this.store.markStepup(session.id);
		let done;
		try {
			done = await this.mateLaunches.approve(user, l, pending.content ? { content: pending.content, assertion: JSON.stringify(body.response) } : undefined);
		} catch (err) {
			if (err instanceof HostedError) return this.json(c, 409, { error: err.message });
			throw err;
		}
		const { launch, machine, mate } = done;
		if (launch.state === 'failed') return this.json(c, 409, { error: launch.message ?? 'Its machine could not be created.' });
		if (machine && mate) {
			await this.store.audit('hosted.created', { userId: user.id, ip: c.ip, detail: { machine: machine.name, size: machine.size, region: machine.region, plan: machine.plan, crew: machine.crew, agent: machine.agent, auth: machine.auth } });
			await this.store.audit('mate.launched', { userId: user.id, deviceId: l.device_id, ip: c.ip, detail: { mate: mate.name, machine: machine.name, linked: !!pending.content } });
		}
		this.json(c, 200, { ok: true, next: launch.mate_id ? `/mates/${launch.mate_id}/hand` : '/mates' });
	}

	/** Hand a planned mate to its Firstmate: Open lands in that machine's chat with the request typed in. */
	private async mateHand(c: Ctx, id: string) {
		const { views, mates } = await this.fleet(c.auth!.user.id);
		const mate = mates.find((m) => m.id === id);
		if (!mate) return this.message(c, 404, 'Not found', 'That mate is not in your account.');
		const f = views.find((v) => v.ref === mate.parent_ref);
		const on = mate.machine_ref !== mate.parent_ref ? views.find((v) => v.ref === mate.machine_ref) : undefined;
		const machine = on ? { name: on.name, slug: machineSlug(on.name) } : undefined;
		const handoff = { gateway: controlOrigin(this.config), brandName: this.config.rpName };
		const open = f?.reachable && f.device ? this.openForm(c, f.device, this.hub.link(f.device.id), { next: mateDraftPath(mate, handoff, machine, f.kind === 'hosted'), label: `Open ${f.name} with the request` }) : '';
		this.page(c, mate.name, mateHandPage(mate, handoff, f, open, on, on?.hosted ? await this.mateLinkNote(c.auth!.user.id, mate, f, on.hosted) : ''), { active: 'mates' });
	}

	/** How the mate's Firstmate reaches its machine: approved already, or the passkey approval still to give. */
	private async mateLinkNote(userId: string, mate: Mate, f: MachineView | undefined, m: HostedMachine): Promise<Html> {
		const signed = parseMateList((await this.store.getMateList(m.id))?.content);
		const keys = await this.store.listSshKeys(userId);
		const linked = keys.filter((k) => signed?.computers.some((c) => c.id === k.device_id && c.ssh === k.public_key));
		const names = await Promise.all(linked.map(async (k) => (await this.store.getDevice(k.device_id))?.name ?? 'a computer'));
		if (names.length) return html`<p class="small">Reached from ${names.join(', ')}: approved with your passkey.</p>`;
		const parentKey = f?.kind === 'own' && f.device ? keys.find((k) => k.device_id === f.device!.id) : undefined;
		if (parentKey) return html`<p class="small"><a class="button" href="/account/mate-keys/${parentKey.id}?machine=${m.id}">Let ${f!.name} reach it</a> with your passkey.</p>`;
		return html`<p class="small muted">No computer reaches it yet. The request below has ${mate.name}'s Firstmate offer its SSH key; approve it on Fleetyard with your passkey when it asks.</p>`;
	}

	private async mateRetire(c: Ctx, id: string) {
		const { user } = c.auth!;
		const mate = await this.store.retireMate(user.id, id);
		if (mate) await this.store.audit('mate.retired', { userId: user.id, ip: c.ip, detail: { mate: mate.name } });
		this.redirect(c, '/mates');
	}

	// ---- pairing approval ----

	/** `fleet` is the address of the fleet the machine is being connected for, to tick on approval. */
	private pairPage(c: Ctx, error: string | null, fleet: string | null = null, code: string | null = null, cancelled = false) {
		// Fleetyard v1: connecting starts in Wheelhouse, which may send its code along; it is only filled in, never looked up by itself.
		const typed = this.v1 && code ? normalizeCode(code).slice(0, 8) : '';
		// Fleetyard v1 makes a one-time pairing key to paste into Wheelhouse (protocol.md §3.7); typing a
		// code stays for a Wheelhouse from before, which sends its code along.
		if (this.v1) {
			const hint = fleet && FLEET_HINT.test(fleet) ? fleet : '';
			return this.page(c, 'Connect a computer', pairKeyPage({ code: typed, fleet: hint, error, cancelled, minutes: PAIRING_KEY_TTL / 60_000 }), { active: 'account', narrow: true });
		}
		this.page(
			c,
			this.v1 ? 'Connect a computer' : 'Pair a machine',
			html`<section class="card">
				<h1>${this.v1 ? 'Connect a computer' : 'Pair a machine'}</h1>
				<ol class="steps">
					${this.v1
						? html`<li>In ${BRAND.app}, open Fleet and press Connect. It shows a code like <span class="mono">BCDF-2345</span> and a key fingerprint.</li>`
						: html`<li>On the machine running ${BRAND.app}, start the connector. It shows a code like <span class="mono">BCDF-2345</span> and a key fingerprint.</li>`}
					<li>Type the code here, exactly as that machine's own screen shows it. Never use a code someone sent you.</li>
				</ol>
				<form method="post" action="/pair" class="code-form">
					${fleet && FLEET_HINT.test(fleet) ? html`<input type="hidden" name="fleet" value="${fleet}">` : ''}
					<label>Code <input name="code" required autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="XXXX-XXXX" class="mono code"${typed ? html` value="${typed}"` : ''}></label>
					<button class="primary">Continue</button>
				</form>
				${error ? html`<p class="error">${error}</p>` : ''}
			</section>`,
			{ active: 'pair', narrow: true }
		);
	}

	private async pairLookup(c: Ctx, body: Record<string, unknown>) {
		const code = normalizeCode(String(body.code ?? ''));
		const fleet = typeof body.fleet === 'string' && FLEET_HINT.test(body.fleet) ? `fleet=${encodeURIComponent(body.fleet)}` : '';
		const pairing = code.length === 8 ? await this.store.findPendingPairingByCode(code) : undefined;
		if (!pairing) return this.redirect(c, `/pair?error=${encodeURIComponent('No pending pairing has that code. Codes expire after 10 minutes.')}${fleet && `&${fleet}`}`);
		this.redirect(c, `/pair/${pairing.id}${fleet && `?${fleet}`}`);
	}

	/** How the pairing's IP compares with the approver's (design.md, "Machines"). */
	private networkCheck(pairing: Pairing, approverIp: string): 'same_ip' | 'same_network' | 'different_network' | 'mixed' | 'unknown' {
		const a = pairing.ip.replace(/^::ffff:/, '');
		const b = approverIp.replace(/^::ffff:/, '');
		if (!a || !b) return 'unknown';
		// Behind a proxy, a private address is the proxy's own hop, not the client: comparing
		// those would hide the warning from everyone.
		if (this.config.trustProxy && (isPrivateIp(a) || isPrivateIp(b))) return 'unknown';
		if (a === b) return 'same_ip';
		const v4 = (ip: string) => /^\d+\.\d+\.\d+\.\d+$/.test(ip);
		if (v4(a) !== v4(b)) return 'mixed';
		const net = (ip: string) => (v4(ip) ? ip.split('.').slice(0, 3).join('.') : expand6(ip).slice(0, 3).join(':'));
		return net(a) === net(b) ? 'same_network' : 'different_network';
	}

	private async pendingPairing(c: Ctx, id: string): Promise<Pairing | undefined> {
		const pairing = await this.store.getPairing(id);
		if (!pairing || pairing.status !== 'pending' || pairing.expires_at <= Date.now()) {
			this.message(c, 410, 'Pairing not available', 'This pairing has expired or was already decided. Start the connector again for a new code.');
			return undefined;
		}
		return pairing;
	}

	/**
	 * The organisation fleets an approver may connect a machine to (docs/design.md, "Machines as
	 * grants"); undefined where fleets are held back or this gateway has none, so approval offers no
	 * choice and the machine joins every fleet its owner is in, as before.
	 */
	private async connectable(c: Ctx): Promise<FleetOf[] | undefined> {
		if (!this.fleetRoutes || this.v1 || this.heldBack(c.auth!.user).has('teams')) return undefined;
		return (await this.fleetRoutes.fleets.visible(c.auth!.user.id)).filter((f) => f.kind === 'company');
	}

	private async pairApprovalPage(c: Ctx, id: string, fleetHint: string | null = null) {
		const pairing = await this.pendingPairing(c, id);
		if (!pairing) return;
		const fleets = await this.connectable(c);
		// Tick the fleet it is being connected for; with no such fleet named, the only one there is.
		const ticked = (f: FleetOf) => (fleetHint ? f.slug === fleetHint : fleets?.length === 1);
		const verdict = this.networkCheck(pairing, c.ip);
		const headline: Record<typeof verdict, string> = {
			same_ip: '',
			same_network: 'This pairing came from a different IP address than yours, on the same network.',
			different_network: 'This pairing came from a different network than yours.',
			mixed: "This pairing came from a different IP address, and the networks can't be compared.",
			unknown: "The gateway can't see where this pairing came from, so it can't compare networks."
		};
		const warning =
			verdict === 'same_ip'
				? ''
				: html`<div class="warning" role="alert">
					<strong>${headline[verdict]}</strong>
					<p>It was started from <span class="mono">${pairing.ip || 'an unknown address'}</span> (no location lookup is available, so this is just the IP); you are on <span class="mono">${c.ip || 'an unknown address'}</span>.
					${verdict === 'mixed' ? 'One address is IPv4 and the other IPv6, so this check proves nothing either way.' : ''}
					Only approve a machine you are setting up yourself and can see right now. If someone sent you this code, deny it.</p>
				</div>`;
		const choices = pairing.choices ? pairing.choices.split(',') : [pairing.fingerprint];
		// Protocol 2: approving signs the machine's challenge, and the machine pins these (§3.2).
		const pins = pairing.pin_challenge ? pinnables(await this.store.listPasskeys(c.auth!.user.id)) : [];
		const signs = this.signsPins(pairing, pins);
		// Where passkeys are optional, someone with none approves by having signed in recently, and the machine pins nothing.
		const unpinned = pairing.pin_challenge && !signs
			? html`<p class="small" data-unpinned>You have no passkey, so this machine won't check sessions itself: anyone signed in as you can open it. Add a passkey on Account, then pair it again, for it to check every session.</p>`
			: '';
		if (this.v1) {
			const pinList = signs
				? html`<div class="pins card"><p class="small">This computer checks every session itself. Connecting with your passkey makes it trust only these passkeys of yours; Wheelhouse shows the same fingerprints:</p>
						<ul class="list">${pins.map((p) => html`<li><strong>${p.name}</strong> <span class="mono">${passkeyFingerprint(p.publicKey)}</span></li>`)}</ul></div>`
				: unpinned;
			const attrs = signs ? html`data-sign-pairing` : html`data-stepup-form="${this.stepupMode(c)}"`;
			const body = connectPage({ pairing: { ...pairing, choices }, warning, pins: pinList, form: { attrs, hidden: signs ? 'pin' : 'stepup', stepup: this.stepupMode(c) } });
			return this.page(c, 'Connect this computer?', body, { active: 'account', narrow: true });
		}
		this.page(
			c,
			'Approve this machine?',
			html`<section class="card">
				<h1>Approve this machine?</h1>
				${warning}
				<dl class="facts">
					<div><dt>Platform</dt><dd>${pairing.platform || '—'}</dd></div>
					<div><dt>${BRAND.app}</dt><dd>${pairing.agent_version || '—'}</dd></div>
					<div><dt>Started</dt><dd>${ago(pairing.created_at)} · ${when(pairing.created_at)}</dd></div>
					<div><dt>From</dt><dd class="mono">${pairing.ip || '—'}</dd></div>
				</dl>
				<p>Approving lets anyone signed in as you use this machine's terminals and files through the gateway.</p>
				${unpinned}
				${signs
					? html`<div class="pins">
						<p>This machine checks every session itself. Approving with your passkey makes it trust only these passkeys of yours; it shows the same fingerprints:</p>
						<ul class="list">${pins.map((p) => html`<li><strong>${p.name}</strong> <span class="mono">${passkeyFingerprint(p.publicKey)}</span></li>`)}</ul>
					</div>`
					: ''}
				<form method="post" action="/pair/${pairing.id}/approve" ${signs ? html`data-sign-pairing` : html`data-stepup-form="${this.stepupMode(c)}"`} data-fingerprint-pick>
					<label>Machine name <input name="name" value="${pairing.name}" maxlength="60" required></label>
					${fleets ? connectToFleets(fleets, ticked) : ''}
					<fieldset class="picks">
						<legend>Which fingerprint does the machine show?</legend>
						<p class="small muted">The connector prints its key fingerprint next to the code. Pick the one that matches. A wrong pick denies this pairing.</p>
						${choices.map((fp) => html`<label class="pick"><input type="radio" name="fingerprint" value="${fp}" required> <span class="mono">${fp}</span></label>`)}
					</fieldset>
					<input type="hidden" name="${signs ? 'pin' : 'stepup'}" value="">
					<div class="actions"><button class="primary" data-approve disabled>${this.passkeysOptional && !signs ? 'Approve' : 'Approve with passkey'}</button></div>
				</form>
				<form method="post" action="/pair/${pairing.id}/deny" data-stepup-form="${this.stepupMode(c)}"><input type="hidden" name="stepup" value=""><button class="danger">Deny</button></form>
			</section>`,
			{ active: 'pair', narrow: true }
		);
	}

	/**
	 * Whether approving this pairing signs its pin challenge (protocol.md §3.2), so the machine pins
	 * `pins`: always when it asks for one, unless passkeys are optional and the approver has none it
	 * can pin, who then approves with a fresh sign-in and leaves it unpinned (version 1).
	 */
	private signsPins(pairing: Pairing, pins: PinnedPasskey[]): boolean {
		return !!pairing.pin_challenge && (pins.length > 0 || !this.passkeysOptional);
	}

	/** Options for signing a pairing's pin challenge (protocol.md §3.2), as the approval's step-up. */
	private async pairPinOptions(c: Ctx, id: string) {
		const { user, session } = c.auth!;
		const pairing = await this.store.getPairing(id);
		if (!pairing || pairing.status !== 'pending' || pairing.expires_at <= Date.now() || !pairing.pin_challenge) {
			return this.json(c, 410, { error: 'This pairing has expired or was already decided.' });
		}
		const passkeys = await this.store.listPasskeys(user.id);
		const ids = new Set(pinnables(passkeys).map((p) => p.id));
		const allow = passkeys.filter((p) => ids.has(p.id));
		this.json(c, 200, await this.passkeys.authenticationOptions(`pin:${session.id}:${pairing.id}`, allow, pairing.pin_challenge));
	}

	private async pairApprove(c: Ctx, id: string, body: Record<string, unknown>) {
		const { user, session } = c.auth!;
		const pairing = await this.pendingPairing(c, id);
		if (!pairing) return;
		// A pairing that pins passkeys is approved by signing its challenge, which is also the step-up.
		let pinned: { passkeys: PinnedPasskey[]; assertion: unknown } | null = null;
		if (this.signsPins(pairing, pinnables(await this.store.listPasskeys(user.id)))) {
			let signed: { ceremonyId?: unknown; response?: unknown } = {};
			try {
				signed = JSON.parse(String(body.pin ?? ''));
			} catch {
				// not signed
			}
			const signer = await this.passkeys.verifyAuthentication(signed.ceremonyId, signed.response, `pin:${session.id}:${pairing.id}`);
			if (!signer || signer.id !== user.id) {
				return this.message(c, 401, 'Confirm with your passkey', html`Approving this machine needs your passkey. <a href="/pair/${pairing.id}">Try again</a>.`);
			}
			await this.store.markStepup(session.id);
			pinned = { passkeys: pinnables(await this.store.listPasskeys(user.id)), assertion: signed.response };
		} else if (!(await this.stepup(c, body, 'decide on this machine'))) return;
		const detail = { pairing: pairing.id, startIp: pairing.ip, approverIp: c.ip };
		if (String(body.fingerprint ?? '') !== pairing.fingerprint) {
			if (await this.store.denyPairing(pairing.id, user.id)) {
				await this.store.audit('pairing.denied', { userId: user.id, ip: c.ip, detail: { ...detail, reason: 'wrong_fingerprint' } });
			}
			return this.message(
				c,
				400,
				'Pairing denied',
				"That wasn't the fingerprint of the key that started this pairing, so it has been denied. If you are setting up this machine yourself, start the connector again and pick the fingerprint it prints."
			);
		}
		const refused = await this.pairingRefused(user.id);
		if (refused) return this.message(c, refused.status, refused.status === 403 ? 'Pairing unavailable' : 'Too many machines', refused.message);
		const name = String(body.name ?? '').trim().slice(0, 60) || pairing.name;
		// Only fleets this person is in, ticked; none ticked is a machine that is theirs alone.
		const fleets = (await this.connectable(c))?.filter((f) => body[`fleet_${f.id}`] === '1');
		const device = await this.store.approvePairing(pairing.id, user.id, name, pinned && JSON.stringify(pinned), fleets?.map((f) => f.id));
		if (!device) return this.message(c, 410, 'Pairing not available', 'This pairing has expired or was already decided.');
		const joined = await this.store.grants.fleetsOf(device.id);
		this.usageMetrics?.remotePaired();
		await this.store.audit('pairing.approved', {
			userId: user.id,
			deviceId: device.id,
			ip: c.ip,
			detail: { ...detail, fingerprint: device.fingerprint, fleets: joined.map((f) => f.id), ...(pinned ? { pinned: pinned.passkeys.length } : {}) }
		});
		if (this.v1) {
			const pinList = pinned
				? html`<p class="small">It checks every session itself, trusting only these passkeys of yours. Check that Wheelhouse shows the same fingerprints:</p>
					<ul class="list">${pinned.passkeys.map((p) => html`<li><strong>${p.name}</strong> <span class="mono">${passkeyFingerprint(p.publicKey)}</span></li>`)}</ul>`
				: '';
			return this.page(c, 'Connected', connectedPage(device.name, pinList), { active: 'account', narrow: true });
		}
		this.page(
			c,
			'Machine paired',
			html`<section class="card"><h1>${device.name} is paired</h1><p>The connector on that machine picks this up within a few seconds and connects. It then shows as online on <a href="/machines">My machines</a>.</p>
			${fleets
				? html`<p data-paired-fleets>${joined.length
						? html`Its Firstmate shows in ${joined.map((f, i) => html`${i ? (i === joined.length - 1 ? ' and ' : ', ') : ''}<a href="/fleets/${f.slug}/firstmates">${f.name}</a>`)}.`
						: 'It is in none of your fleets.'} Change that in <a href="/account/machines">Your machines</a>.</p>`
				: ''}
			${pinned
				? html`<p>It checks every session itself, trusting only these passkeys of yours. Check that it shows the same fingerprints:</p>
					<ul class="list">${pinned.passkeys.map((p) => html`<li><strong>${p.name}</strong> <span class="mono">${passkeyFingerprint(p.publicKey)}</span></li>`)}</ul>`
				: ''}</section>`,
			{ narrow: true }
		);
	}

	/** Why this user may not pair another computer now: remotes off for them, or as many as they may have. */
	async pairingRefused(userId: string): Promise<{ status: number; error: string; message: string } | undefined> {
		const { remotes } = await this.entitlements.personal(userId);
		if (!remotes.on) return { status: 403, error: 'remotes_off', message: 'Remotes are disabled for this fleet.' };
		const { devices } = remotes.limits;
		if (!fits(devices, await this.store.countDevices(userId))) {
			return { status: 429, error: 'too_many_machines', message: `You can pair up to ${devices} machines. Remove one first.` };
		}
		return undefined;
	}

	// ---- one-time pairing keys (protocol.md §3.7) ----

	/**
	 * Starts making a pairing key: the key is drawn now and kept here, and the passkey signs a challenge
	 * made from it, so the computer that redeems it can check the signature. It is shown only once signed.
	 */
	private async pairingKeyOptions(c: Ctx) {
		const { user, session } = c.auth!;
		const key = newPairingKey();
		const passkeys = await this.store.listPasskeys(user.id);
		const ids = new Set(pinnables(passkeys).map((p) => p.id));
		const allow = passkeys.filter((p) => ids.has(p.id));
		// Where passkeys are optional, someone with none makes the key with a fresh sign-in, and the computer pins nothing.
		if (this.passkeysOptional && !allow.length) {
			if (!this.fresh(session)) return this.json(c, 401, { error: 'You signed in more than 15 minutes ago. Sign out, sign in again, then make the key.' });
			return this.json(c, 200, await this.makePairingKey(c, key, null, false));
		}
		const { ceremonyId, options } = await this.passkeys.authenticationOptions(`pairkey:${session.id}`, allow, pairingKeyChallenge(key));
		this.pairingKeySignings.set(ceremonyId, { sessionId: session.id, key });
		while (this.pairingKeySignings.size > 200) this.pairingKeySignings.delete(this.pairingKeySignings.keys().next().value!);
		this.json(c, 200, { ceremonyId, options });
	}

	private async pairingKeyVerify(c: Ctx, body: Record<string, unknown>) {
		const { user, session } = c.auth!;
		const pending = typeof body.ceremonyId === 'string' ? this.pairingKeySignings.get(body.ceremonyId) : undefined;
		if (typeof body.ceremonyId === 'string') this.pairingKeySignings.delete(body.ceremonyId);
		const signer = await this.passkeys.verifyAuthentication(body.ceremonyId, body.response, `pairkey:${session.id}`);
		if (!pending || pending.sessionId !== session.id || !signer || signer.id !== user.id) {
			return this.json(c, 401, { error: 'Making a pairing key needs your passkey. Try again.' });
		}
		await this.store.markStepup(session.id);
		// What the computer redeeming it pins: the account's passkeys, and this signature over the key's challenge.
		const pins = pinnables(await this.store.listPasskeys(user.id));
		this.json(c, 200, await this.makePairingKey(c, pending.key, pins.length ? JSON.stringify({ passkeys: pins, assertion: body.response }) : null, true));
	}

	/**
	 * Keeps a pairing key (its hash) and what the computer redeeming it pins, if anything; returns the
	 * key to show once. `passkey`: a passkey confirmed it, not only a recent sign-in.
	 */
	private async makePairingKey(c: Ctx, key: string, pins: string | null, passkey: boolean) {
		const { user } = c.auth!;
		const made = await this.store.createPairingKey(user.id, pairingKeyHash(key), pins, c.ip);
		await this.store.audit('pairing_key.made', { userId: user.id, ip: c.ip, detail: { key: made.id, ...(passkey ? {} : { passkey: false }) } });
		return { id: made.id, key, expiresIn: Math.round((made.expires_at - made.created_at) / 1000) };
	}

	/** Whether a key of yours is still waiting, and once used, the computer it connected. */
	private async pairingKeyStatus(c: Ctx, id: string) {
		const key = await this.store.getPairingKey(id);
		if (!key || key.user_id !== c.auth!.user.id) return this.json(c, 404, { error: 'No such pairing key.' });
		const now = this.store.now();
		if (key.pairing_id) {
			const pairing = await this.store.getPairing(key.pairing_id);
			const device = pairing?.device_id ? await this.store.getDevice(pairing.device_id) : undefined;
			return this.json(c, 200, {
				status: 'used',
				computer: device && { id: device.id, name: device.name, platform: device.platform, ip: pairing!.ip, fingerprint: device.fingerprint, removed: !!device.revoked_at }
			});
		}
		if (key.used_at) return this.json(c, 200, { status: 'used' });
		if (key.cancelled_at) return this.json(c, 200, { status: 'cancelled' });
		if (key.expires_at <= now) return this.json(c, 200, { status: 'expired' });
		this.json(c, 200, { status: 'waiting', expiresIn: Math.round((key.expires_at - now) / 1000) });
	}

	private async pairingKeyCancel(c: Ctx, id: string) {
		const { user } = c.auth!;
		if (await this.store.cancelPairingKey(id, user.id)) {
			await this.store.audit('pairing_key.cancelled', { userId: user.id, ip: c.ip, detail: { key: id } });
		}
		this.redirect(c, '/pair?cancelled=1');
	}

	/** A computer was paired with one of the user's keys: mail them, so one they didn't expect can be disconnected. */
	async pairedWithKey(device: Device, ip: string): Promise<void> {
		this.usageMetrics?.remotePaired();
		const user = await this.store.getUser(device.user_id);
		const to = user?.emails.split(',').find(Boolean);
		if (!this.mailer || !to) return;
		await this.mailer.send({
			to,
			subject: `${device.name} was connected to your ${this.config.rpName} account`,
			text: `${device.name}${device.platform ? ` (${device.platform})` : ''} was connected to your account with a pairing key you made, from ${ip || 'an unknown address'}.\n\nDevice key: ${device.fingerprint}\n\nIf this wasn't you, disconnect it now: ${controlOrigin(this.config)}/account\n`
		});
	}

	private async pairDeny(c: Ctx, id: string, body: Record<string, unknown>) {
		const { user } = c.auth!;
		const pairing = await this.pendingPairing(c, id);
		if (!pairing) return;
		if (!(await this.stepup(c, body, 'decide on this machine'))) return;
		if (await this.store.denyPairing(id, user.id)) {
			await this.store.audit('pairing.denied', { userId: user.id, ip: c.ip, detail: { pairing: id, startIp: pairing.ip, approverIp: c.ip, reason: 'user' } });
		}
		this.message(c, 200, 'Pairing denied', 'The connector on that machine will stop and discard its key.');
	}

	// ---- activity ----

	private async activityPage(c: Ctx) {
		const { user } = c.auth!;
		const audit = user.is_admin ? (await this.entitlements.personal(user.id)).audit : undefined;
		const all = !!audit?.on && c.url.searchParams.get('all') === '1';
		const days = all ? audit?.limits.retention_days : null;
		const rows = await this.store.listAudit(all ? null : user.id, 300, days == null ? 0 : this.store.now() - days * 24 * 60 * 60 * 1000);
		// Removed machines too: their rows still name them.
		const devices = new Map((await this.store.deviceNames(user.id)).map((d) => [d.id, d.name]));
		const names = new Map((all ? await this.store.listUsers() : [user]).map((u) => [u.id, u.name]));
		this.page(
			c,
			'Activity',
			html`<div class="page-head"><h1>Activity</h1>${audit?.on ? html`<a class="button" href="/activity${all ? '' : '?all=1'}">${all ? 'Only mine' : 'Everyone'}</a>` : ''}</div>
			<table class="log">
				<thead><tr><th>When</th>${all ? html`<th>User</th>` : ''}<th>Event</th><th>Machine</th><th>IP</th><th>Details</th></tr></thead>
				<tbody>${rows.map((r) => html`<tr>
					<td title="${when(r.at)}">${ago(r.at)}</td>
					${all ? html`<td>${names.get(r.user_id ?? '') ?? ''}</td>` : ''}
					<td>${r.kind}</td>
					<td>${devices.get(r.device_id ?? '') ?? machineNamed(r.detail) ?? (r.device_id ? r.device_id.slice(0, 8) : '')}</td>
					<td class="mono">${r.ip}</td>
					<td class="small mono">${describe(r.detail)}</td>
				</tr>`)}</tbody>
			</table>`,
			{ active: 'activity' }
		);
	}

	// ---- account ----

	private async accountPage(c: Ctx) {
		const { user } = c.auth!;
		const passkeys = await this.store.listPasskeys(user.id);
		this.page(
			c,
			'Account',
			html`<div class="page-head"><h1>${user.name}</h1><div class="actions"><a class="button" href="/activity" data-audit-log>${icon('activity', 16)} Audit log</a></div></div>
			${user.oidc_subject && this.sso.some((s) => s.oidc.c.issuer === user.oidc_issuer)
				? html`<section class="card" data-oidc-account>
						<h2>${this.issuerName(user.oidc_issuer)}</h2>
						<p>You sign in with ${this.issuerName(user.oidc_issuer)}${user.oidc_emails ? html` as <strong>${splitEmails(user.oidc_emails)[0]}</strong>` : ''}.</p>
					</section>`
				: ''}
			${this.passwords && user.password_email
				? html`<section class="card" data-password-account>
						<h2>Email and password</h2>
						<p>You sign in with <strong>${user.password_email}</strong> and a password${this.emailLinks ? ', or a link we email you' : ''}. <a href="/auth/password/forgot?email=${encodeURIComponent(user.password_email)}">Choose a new password</a>: we email you a link.</p>
					</section>`
				: this.emailLinks && user.password_email
					? html`<section class="card" data-password-account>
							<h2>Email</h2>
							<p>You sign in with <strong>${user.password_email}</strong>: we email you a link.</p>
						</section>`
					: ''}
			${this.github || user.github_login
				? html`<section class="card" data-github-account>
						<h2>GitHub</h2>
						<p>You sign in with GitHub as <strong>${user.github_login ?? 'no one yet'}</strong>. Your hosted machines' <span class="mono">gh</span> and git use this account too, so their crew can clone, push and open pull requests as you. Signing in again hands them the new token.</p>
					</section>`
				: ''}
			<section class="card">
				<h2>Passkeys</h2>
				${this.passkeysOptionalNote()}
				<p class="small muted">Machines that check sessions themselves trust the passkeys you had when you paired them. After adding or removing one, update them from My machines. A machine shows the fingerprints it trusts.</p>
				<ul class="list">${passkeys.map((p) => html`<li>
					<div><strong>${p.name}</strong><span class="small muted"> · added ${ago(p.created_at)} · last used ${ago(p.last_used_at)}</span>${fingerprintOf(p)}</div>
					<div class="actions">
						<form method="post" action="/account/passkeys/${p.id}/rename" class="inline"><input name="name" value="${p.name}" maxlength="60" aria-label="Passkey name"><button>Rename</button></form>
						${passkeys.length > 1 ? html`<form method="post" action="/account/passkeys/${p.id}/remove" data-confirm="Remove this passkey?"><button class="danger">Remove</button></form>` : ''}
					</div>
				</li>`)}</ul>
				<form method="post" action="/account/passkeys/new" data-stepup-form="${this.stepupMode(c)}"><input type="hidden" name="stepup" value=""><button>Add a passkey</button></form>
			</section>
			${await this.mateKeysSection(user)}
			<section class="card">
				<h2>Sessions</h2>
				<div class="actions">
					<form method="post" action="/signout"><button>Sign out</button></form>
					<form method="post" action="/signout-all" data-confirm="Sign out on every device and end every open session?"><button class="danger">Sign out everywhere</button></form>
				</div>
			</section>`,
			{ active: 'account', narrow: true }
		);
	}

	// ---- computers linked to hosted machines (protocol.md §6.8) ----

	/** The account's computers that can reach, or are waiting to reach, hosted machines. */
	private async mateKeysSection(user: User): Promise<Html | ''> {
		const keys = await this.store.listSshKeys(user.id);
		if (!keys.length) return '';
		const names = new Map((await this.store.deviceNames(user.id)).map((d) => [d.id, d.name]));
		const lists = (await this.store.listMateLists(user.id)).map((l) => parseMateList(l.content));
		const machines = (await this.store.listHosted(user.id)).length;
		return html`<section class="card" data-mate-keys>
			<h2>Linked computers</h2>
			<p class="small muted">Computers you paired that can reach your hosted machines through ${this.config.rpName}. You approve each computer for each machine with a passkey, and the machine checks your approval itself.</p>
			${await this.matesRefused(user.id)}
			<ul class="list">${keys.map((k) => {
				const n = lists.filter((l) => l?.computers.some((c) => c.id === k.device_id && c.ssh === k.public_key)).length;
				return html`<li>
				<div><strong>${names.get(k.device_id) ?? 'A computer'}</strong><span class="small muted"> · ${n ? `approved for ${n} of ${machines} machine${machines === 1 ? '' : 's'}` : 'waiting for your approval'}</span><div class="mono small">Code: ${sshShortCode(k.public_key)}</div></div>
				<div class="actions"><a class="button" href="/account/mate-keys/${k.id}">${n ? 'Manage' : 'Approve'}</a></div>
			</li>`;
			})}</ul>
		</section>`;
	}

	/** The owner's machines, as connected now, that refused their latest mate list, and why (protocol.md §6.8). */
	private async matesRefused(userId: string, machineId?: string): Promise<Html | ''> {
		const versions = new Map((await this.store.listMateLists(userId)).map((l) => [l.machine_id, l.version]));
		const machines = await this.store.listHosted(userId);
		const refused = (machineId ? machines.filter((machine) => machine.id === machineId) : machines).flatMap((m) => {
			const reason = this.hosted.sshRefusal(m, versions.get(m.id));
			return reason ? [{ m, reason }] : [];
		});
		if (!refused.length) return '';
		return html`<div class="warning" data-mates-refused>
			<p><strong>A machine refused your latest approval.</strong> Until it takes a list, it lets in no computer through ${this.config.rpName}.</p>
			<ul>${refused.map(({ m, reason }) => html`<li><strong>${m.name}</strong> refused it: ${reason}.</li>`)}</ul>
			<p class="small">A machine takes only a list signed by a passkey it trusts. Update the passkeys it trusts on <a href="/machines">Machines</a>, signing with one it already trusts; it then takes the list.</p>
		</div>`;
	}

	/**
	 * Whether the owner can sign a new mate list for a machine now (protocol.md §6.8): the account's
	 * passkeys it pinned, or why it is skipped. A skipped machine never holds up the others.
	 */
	private mateSigners(m: HostedMachine, passkeys: Passkey[]): { allow: Passkey[] } | { skip: string } {
		if (m.state === 'failed' || m.state === 'deleting' || m.state === 'deleted') return { skip: `not available: it is ${m.state}` };
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		if (link && !link.features.includes('ssh')) return { skip: 'its connector needs an update before this connection is available' };
		const pins = new Set(this.hosted.machinePins(m) ?? []);
		const allow = passkeys.filter((p) => pins.has(p.id) && pinnable(p));
		return allow.length ? { allow } : { skip: 'needs passkey update: it trusts none of your passkeys' };
	}

	private async mateKeyPage(c: Ctx, id: string, machineId?: string) {
		const { user } = c.auth!;
		const key = await this.store.getSshKey(user.id, id);
		if (!key) return this.message(c, 404, 'Not found', 'That computer is not linked to your account.');
		const device = await this.store.getDevice(key.device_id);
		const name = device?.name ?? 'A computer';
		const code = sshShortCode(key.public_key);
		const live = !key.revoked_at && !!device && !device.revoked_at;
		const passkeys = await this.store.listPasskeys(user.id);
		const lists = new Map((await this.store.listMateLists(user.id)).map((l) => [l.machine_id, l]));
		const machines: (HostedMachine | undefined)[] = machineId ? [await this.store.getHosted(machineId)] : await this.store.listHosted(user.id);
		const scopedMachine = machineId ? machines[0] : undefined;
		if (machineId && (!scopedMachine || scopedMachine.user_id !== user.id || scopedMachine.state === 'deleted')) return this.message(c, 404, 'Not found', 'That machine is not in your account.');
		const selected = machines.filter((machine): machine is HostedMachine => !!machine && machine.user_id === user.id && machine.state !== 'deleted');
		const rows = selected.map((m) => {
			const signed = lists.get(m.id);
			const approved = !!parseMateList(signed?.content)?.computers.some((c) => c.id === key.device_id && c.ssh === key.public_key);
			const online = !!(m.device_id && this.hub.link(m.device_id));
			const signers = this.mateSigners(m, passkeys);
			const refusal = this.hosted.sshRefusal(m, signed?.version);
			const took = approved && this.hosted.sshKeysReady(m, key.device_id, signed?.version);
			const status =
				'skip' in signers
					? signers.skip
					: refusal
						? `didn't take your latest approval: ${refusal}`
						: approved
							? took
								? 'Took your approval'
								: online
									? `Waiting for ${m.name} to take your approval`
									: `Will take your approval when ${m.name} starts`
							: online
								? 'Waiting for your approval'
								: `Waiting for your approval when ${m.name} starts`;
			const next = scopedMachine ? `/account/mate-keys/${key.id}?machine=${scopedMachine.id}` : `/account/mate-keys/${key.id}`;
			const form =
				'skip' in signers
					? ''
					: approved
						? html`<form method="post" action="/account/mate-keys/${key.id}/machines/${m.id}/remove" data-sign-mates data-next="${next}" data-confirm="Unlink ${name} from ${m.name}?"><button class="danger">Unlink</button></form>`
						: html`<form method="post" action="/account/mate-keys/${key.id}/machines/${m.id}/approve" data-sign-mates data-next="${next}"><button class="primary">Approve with passkey</button></form>`;
			return html`<li data-mate-machine="${m.id}"><div><strong>${m.name}</strong><span class="small muted" data-mate-status> · ${status}</span></div><div class="actions">${form}</div></li>`;
		});
		const scoped = scopedMachine;
		this.page(
			c,
			scoped ? `Approve this computer for ${scoped.name}` : 'Linked computer',
			html`<section class="card">
				<h1>${scoped ? `Let ${name} reach ${scoped.name}?` : `Let ${name} reach your hosted machines?`}</h1>
				<dl class="facts">
					<div><dt>Computer</dt><dd>${name}${device ? html` <span class="mono small">${device.fingerprint}</span>` : ''}</dd></div>
					<div><dt>Code</dt><dd><span class="code-match">${code}</span></dd></div>
					<div><dt>Offered</dt><dd>${ago(key.created_at)} · ${when(key.created_at)}</dd></div>
				</dl>
				${live
					? html`${await this.matesRefused(user.id, machineId)}
						<p>Check that Wheelhouse on ${name} shows the same code: <span class="code-match">${code}</span>. Approving lets it reach ${scoped ? scoped.name : 'your hosted machines'} as <span class="mono">captain</span>, who can change anything there. Your passkey signs the approval, and the machine checks it itself: ${this.config.rpName} can't approve a computer on its own.</p>
						<ul class="list">${rows}</ul>`
					: html`<p>This computer was unlinked from your account. It can't reach your machines.</p>`}
				<p class="error" data-error hidden></p>
				<p><a href="/account">Back to Account</a></p>
			</section>`,
			{ active: 'account', narrow: true }
		);
	}

	/**
	 * Approving or removing a computer for one machine: a passkey that machine pinned signs its whole
	 * new mate list (protocol.md §6.8). `options` builds the list and asks for the signature over it;
	 * `verify` keeps it and hands it to the machine.
	 */
	private async mateKeySign(c: Ctx, id: string, machineId: string, action: 'approve' | 'remove', step: 'options' | 'verify', body: Record<string, unknown>) {
		const { user, session } = c.auth!;
		const bind = `mates:${session.id}:${id}:${machineId}:${action}`;
		const m = await this.store.getHosted(machineId);
		if (!m || m.user_id !== user.id || m.state === 'deleted') return this.json(c, 404, { error: 'That machine is not in your account.' });
		if (step === 'options') {
			const key = await this.store.getSshKey(user.id, id);
			const device = key && (await this.store.getDevice(key.device_id));
			if (!key || key.revoked_at || !device || device.revoked_at) return this.json(c, 404, { error: 'That key was replaced or its computer removed.' });
			const signers = this.mateSigners(m, await this.store.listPasskeys(user.id));
			if ('skip' in signers) return this.json(c, 409, { error: `${m.name}: ${signers.skip}.` });
			const current = await this.store.getMateList(m.id);
			const live = new Set((await this.store.listSshKeys(user.id)).map((k) => `${k.device_id} ${k.public_key}`));
			const kept = (parseMateList(current?.content)?.computers ?? []).filter((c) => live.has(`${c.id} ${c.ssh}`));
			const others = kept.filter((c) => c.id !== key.device_id);
			const approved = others.length < kept.length;
			if (action === 'approve' && approved) return this.json(c, 409, { error: `It is approved for ${m.name} already.` });
			if (action === 'remove' && !approved) return this.json(c, 409, { error: `It is not approved for ${m.name}.` });
			const computers: MateComputer[] = action === 'approve' ? [...others, { id: device.id, name: device.name, key: device.public_key, ssh: key.public_key }] : others;
			if (computers.length > MAX_MATE_COMPUTERS) return this.json(c, 409, { error: `At most ${MAX_MATE_COMPUTERS} computers can reach a machine. Remove one first.` });
			const version = (current?.version ?? 0) + 1;
			const content = mateListContent({ machine: m.id, version, computers });
			const { ceremonyId, options } = await this.passkeys.authenticationOptions(bind, signers.allow, mateListChallenge(content));
			this.mateSignings.set(ceremonyId, { userId: user.id, keyId: id, machineId: m.id, action, version, content, allow: signers.allow.map((p) => p.id) });
			while (this.mateSignings.size > 200) this.mateSignings.delete(this.mateSignings.keys().next().value!);
			return this.json(c, 200, { ceremonyId, options });
		}
		const pending = typeof body.ceremonyId === 'string' ? this.mateSignings.get(body.ceremonyId) : undefined;
		if (typeof body.ceremonyId === 'string') this.mateSignings.delete(body.ceremonyId);
		const signer = await this.passkeys.verifyAuthentication(body.ceremonyId, body.response, bind);
		const signedWith = (body.response as { id?: unknown } | undefined)?.id;
		if (!pending || !signer || signer.id !== user.id || pending.userId !== user.id || pending.keyId !== id || pending.machineId !== m.id || !pending.allow.includes(String(signedWith))) {
			return this.json(c, 401, { error: 'Your passkey did not sign the list. Try again.' });
		}
		await this.store.markStepup(session.id);
		if (!(await this.store.putMateList(m.id, user.id, pending.version, pending.content, JSON.stringify(body.response)))) {
			return this.json(c, 409, { error: 'The list changed meanwhile. Reload the page and try again.' });
		}
		const key = await this.store.getSshKey(user.id, id);
		await this.store.audit(action === 'approve' ? 'account.mate_key_approved' : 'account.mate_key_removed', {
			userId: user.id,
			deviceId: key?.device_id ?? null,
			ip: c.ip,
			detail: { machine: m.name, fingerprint: key?.fingerprint, version: pending.version, computers: parseMateList(pending.content)?.computers.length ?? 0 }
		});
		// The machine checks the signature and takes the list now if it is up, or when it starts.
		await this.hosted.deliverSsh(m);
		if (action === 'remove' && key) {
			this.mateLink?.endCaller(key.device_id, m.id);
			await this.store.retireRegisteredMatesOnMachine(user.id, `device:${key.device_id}`, `hosted:${m.id}`);
		}
		this.json(c, 200, { ok: true, next: safeNext(body.next ?? `/account/mate-keys/${id}`) });
	}

	private async newPasskeyPage(c: Ctx, body: Record<string, unknown>) {
		if (!(await this.stepup(c, body, 'add a passkey'))) return;
		this.page(
			c,
			'Add a passkey',
			html`<section class="card"><h1>Add a passkey</h1>
				<form data-add-passkey>
					<label>Name for this passkey <input name="passkeyName" maxlength="60" placeholder="e.g. iPhone"></label>
					<button class="primary" type="submit">Create passkey</button>
				</form>
				<p class="error" data-error hidden></p>
			</section>`,
			{ narrow: true }
		);
	}

	private async addPasskeyOptions(c: Ctx) {
		const { user, session } = c.auth!;
		if (!this.store.stepupFresh(session)) return this.json(c, 401, { error: 'Confirm with your passkey first.' });
		this.json(c, 200, await this.passkeys.registrationOptions(user, await this.store.listPasskeys(user.id), `add:${session.id}`));
	}

	private async addPasskeyVerify(c: Ctx, body: Record<string, unknown>) {
		const { user, session } = c.auth!;
		if (!this.store.stepupFresh(session)) return this.json(c, 401, { error: 'Confirm with your passkey first.' });
		const cred = await this.passkeys.verifyRegistration(body.ceremonyId, body.response, `add:${session.id}`);
		if (!cred || cred.webauthnUserId !== user.webauthn_user_id) return this.json(c, 400, { error: 'The passkey could not be created.' });
		const name = String(body.passkeyName ?? '').trim().slice(0, 60) || 'Passkey';
		await this.store.addPasskey({ id: cred.id, user_id: user.id, public_key: cred.publicKey, counter: cred.counter, transports: cred.transports, name });
		await this.store.audit('account.passkey_added', { userId: user.id, ip: c.ip });
		this.json(c, 200, { ok: true, next: '/account' });
	}

	private async passkeyAction(c: Ctx, id: string, action: string, body: Record<string, unknown>) {
		const { user } = c.auth!;
		if (action === 'rename') {
			const name = String(body.name ?? '').trim().slice(0, 60);
			if (name) await this.store.renamePasskey(user.id, id, name);
		} else if (await this.store.removePasskey(user.id, id)) {
			await this.store.audit('account.passkey_removed', { userId: user.id, ip: c.ip });
		}
		this.redirect(c, '/account');
	}

	// ---- admin ----

	private async adminPage(c: Ctx, created?: { link: string; note: string }) {
		const invites = await this.store.listInvites();
		const requests = await this.store.listAccessRequests();
		const users = await this.store.listUsers();
		const names = new Map(users.map((u) => [u.id, u.name]));
		const now = Date.now();
		const state = (i: (typeof invites)[number]) =>
			i.used_at ? `used by ${names.get(i.used_by ?? '') ?? '?'}` : i.revoked_at ? 'revoked' : i.expires_at < now ? 'expired' : `open, expires ${when(i.expires_at)}`;
		this.page(
			c,
			'Admin',
			html`<h1>Admin</h1>
			${adminTabs('overview')}
			${created
				? html`<section class="card notice"><h2>Invite created</h2><p>Send this link to ${created.note || 'the person'} privately. It is shown only once and works once, for 72 hours.</p>
					<p><input class="mono copy" readonly value="${created.link}" data-select></p></section>`
				: ''}
			${this.passkeysOptional ? html`<section class="card">${this.passkeysOptionalNote()}</section>` : ''}
			${await this.gatewayLimits()}
			${this.requestsSection(requests, names)}
			<section class="card">
				<h2>New invite</h2>
				<form method="post" action="/admin/invites" class="grid-form">
					<input type="hidden" name="once" value="${this.inviteForms.issue(c.auth!.session.id)}">
					<label>For (note) <input name="note" maxlength="100" placeholder="who it is for"></label>
					<label>Kind <select name="kind"><option value="signup">New account</option><option value="recovery">Recovery (add a passkey)</option></select></label>
					<label>Recovery for <select name="userId"><option value="">—</option>${users.map((u) => html`<option value="${u.id}">${u.name}</option>`)}</select></label>
					<label class="check"><input type="checkbox" name="isAdmin" value="1"> Admin</label>
					<button class="primary">Create invite</button>
				</form>
			</section>
			<section class="card">
				<h2>Invites</h2>
				<table class="log"><thead><tr><th>Created</th><th>For</th><th>Kind</th><th>State</th><th></th></tr></thead>
				<tbody>${invites.map((i) => html`<tr><td>${ago(i.created_at)}</td><td>${i.note}</td><td>${i.kind}${i.is_admin ? ' (admin)' : ''}</td><td>${state(i)}</td>
					<td>${!i.used_at && !i.revoked_at && i.expires_at > now ? html`<form method="post" action="/admin/invites/${i.id}/revoke"><button class="link">Revoke</button></form>` : ''}</td></tr>`)}</tbody></table>
			</section>
			${await this.hostedSection(c, users)}
			<section class="card">
				<h2>Users</h2>
				<table class="log"><thead><tr><th>Name</th><th>Identity</th><th>Role</th><th>Joined</th><th></th></tr></thead>
				<tbody>${users.map((u) => html`<tr><td>${u.name}</td><td>${this.identityOf(u)}</td><td>${u.is_admin ? 'admin' : 'user'}${u.disabled_at ? ', disabled' : ''}</td><td>${when(u.created_at)}</td>
					<td>${u.id === c.auth!.user.id ? '' : html`<form method="post" action="/admin/users/${u.id}/${u.disabled_at ? 'enable' : 'disable'}"><button class="link">${u.disabled_at ? 'Enable' : 'Disable'}</button></form>`}</td></tr>`)}</tbody></table>
			</section>`,
			{ active: 'admin' }
		);
	}

	/** Admin > Connected now: how many people are using remotes right now, on which machines (connected.ts). */
	private async adminConnectedPage(c: Ctx) {
		const sessions = await this.store.listAllLiveRelaySessions();
		const links = [...this.hub.links.values()].filter((link) => link.serves);
		const devices = new Map((await this.store.listDevicesWithOwners(links.map((link) => link.device.id))).map((d) => [d.id, d]));
		const online = links.flatMap((link) => {
			const d = devices.get(link.device.id);
			return d ? [{ device_id: d.id, device_name: d.name, owner_name: d.owner_name, online_since: link.connectedAt }] : [];
		});
		this.page(c, 'Connected now', html`<h1>Admin</h1>${adminTabs('connected')}${connectedNowBody(connectedNow(sessions, online))}`, { active: 'admin' });
	}

	/**
	 * The operator's circuit breaker across every fleet (docs/hosted.md, "Gateway limits"): how close
	 * the gateway is to its limits, and a warning once hosted machines are paused at one.
	 */
	private async gatewayLimits(): Promise<Html | ''> {
		if (!this.hosted.enabled) return '';
		const load = await this.hosted.load();
		if (load.maxMachines === undefined && load.monthlyBudget === undefined) {
			return html`<p class="muted small" data-gateway-limits>No gateway-wide limits on hosted machines: set WHC_HOSTED_MAX_MACHINES and WHC_HOSTED_MONTHLY_BUDGET (docs/hosted.md).</p>`;
		}
		const gauge = (label: string, used: number, limit: number | undefined, show: (n: number) => string) => {
			if (limit === undefined) return html`<span class="pill tone-off">${label}: ${show(used)}, no limit</span>`;
			const tone = used >= limit ? 'tone-bad' : used >= limit * 0.8 ? 'tone-warn' : 'tone-good';
			return html`<span class="pill ${tone}">${label}: ${show(used)} of ${show(limit)}</span>`;
		};
		const paused = (load.maxMachines !== undefined && load.running >= load.maxMachines) || (load.monthlyBudget !== undefined && load.spend >= load.monthlyBudget);
		return html`<section class="card${paused ? ' notice' : ''}" data-gateway-limits>
			<h2>Gateway limits</h2>
			<p>${gauge('Running machines', load.running, load.maxMachines, String)} ${gauge('This month', load.spend, load.monthlyBudget, dollars)}</p>
			${paused
				? html`<div class="warning" data-gateway-paused><strong>Hosted machines are paused.</strong><p>Every fleet's new machines and starts are refused until machines stop, the month turns, or you raise WHC_HOSTED_MAX_MACHINES or WHC_HOSTED_MONTHLY_BUDGET.</p></div>`
				: ''}
		</section>`;
	}

	/** Messages from the Contact us form: waiting ones to invite or dismiss, then the latest handled. */
	private requestsSection(requests: AccessRequest[], names: Map<string, string>): Html {
		const waiting = requests.filter((r) => !r.invited_at && !r.dismissed_at).length;
		const who = (r: AccessRequest) =>
			r.kind === 'github' ? html`<a href="https://github.com/${r.contact}" class="mono">${r.contact}</a> <span class="tag">GitHub</span>` : html`<span class="mono">${r.contact}</span> <span class="tag">email</span>`;
		const state = (r: AccessRequest) =>
			r.invited_at ? `invited ${ago(r.invited_at)} by ${names.get(r.handled_by ?? '') ?? '?'}` : r.dismissed_at ? `dismissed ${ago(r.dismissed_at)}` : 'waiting';
		return html`<section class="card" data-access-requests>
			<h2>Messages from the contact form${waiting ? html` <span class="pill tone-warn">${waiting} waiting</span>` : ''}</h2>
			${requests.length
				? html`<table class="log"><thead><tr><th>Asked</th><th>Who</th><th>Note</th><th>State</th><th></th></tr></thead>
					<tbody>${requests.map(
						(r) => html`<tr data-access-request="${r.id}"><td>${ago(r.created_at)}</td><td>${who(r)}</td><td>${r.note}</td><td>${state(r)}</td>
						<td>${r.invited_at || r.dismissed_at
							? ''
							: html`<form method="post" action="/admin/requests/${r.id}/invite"><button class="link">Invite</button></form>
								<form method="post" action="/admin/requests/${r.id}/dismiss"><button class="link">Dismiss</button></form>`}</td></tr>`
					)}</tbody></table>`
				: html`<p class="muted">No one has written yet. The Contact us form on / and /fleetyard lands here.</p>`}
		</section>`;
	}

	/** Invite mints a signup invite for the contact (shown once, like any other) and closes their waiting messages; dismiss closes just this one. */
	private async adminAccessRequest(c: Ctx, id: string, action: 'invite' | 'dismiss') {
		const { user } = c.auth!;
		const r = await this.store.handleAccessRequest(id, action === 'invite' ? 'invited' : 'dismissed', user.id);
		if (!r) return this.redirect(c, '/admin');
		if (action === 'dismiss') {
			await this.store.audit('access.dismissed', { userId: user.id, ip: c.ip, detail: { request: r.id } });
			return this.redirect(c, '/admin');
		}
		const note = r.kind === 'github' ? `GitHub ${r.contact}` : r.contact;
		let made;
		try {
			made = await this.store.createInvite({ kind: 'signup', note, createdBy: user.id });
			await this.store.linkAccessInvite(r, made.invite.id);
		} catch (err) {
			await this.store.reopenAccessRequest(r.id);
			throw err;
		}
		const { invite, token } = made;
		await this.store.audit('invite.created', { userId: user.id, ip: c.ip, detail: { invite: invite.id, kind: 'signup', admin: false, request: r.id } });
		this.redirect(c, this.createdAt(c, token, note));
	}

	/** The admin page that shows a new invite's link, once: a reload of it shows nothing and makes nothing. */
	private createdAt(c: Ctx, token: string, note: string) {
		return `/admin?created=${this.createdInvites.put(c.auth!.session.id, { link: `${controlOrigin(this.config)}/invite/${token}`, note })}`;
	}

	private async adminCreateInvite(c: Ctx, body: Record<string, unknown>) {
		const { user } = c.auth!;
		const kind = body.kind === 'recovery' ? 'recovery' : 'signup';
		const userId = kind === 'recovery' ? String(body.userId ?? '') : '';
		if (kind === 'recovery' && !(await this.store.getUser(userId))) return this.message(c, 400, 'Pick a user', 'A recovery invite needs the user it is for.');
		const note = String(body.note ?? '').trim().slice(0, 100);
		const created = this.inviteForms.run(body.once, c.auth!.session.id, async () => {
			const { invite, token } = await this.store.createInvite({ kind, isAdmin: body.isAdmin === '1' && kind === 'signup', userId: userId || null, note, createdBy: user.id });
			await this.store.audit('invite.created', { userId: user.id, ip: c.ip, detail: { invite: invite.id, kind, admin: invite.is_admin } });
			return this.createdAt(c, token, note);
		});
		if (!created) return this.message(c, 409, 'Not created', html`This form is out of date. <a href="/admin">Open the admin page</a> and try again.`);
		// The same form sent again lands on the first one's result.
		this.redirect(c, await created);
	}

	// ---- hosted machines (docs/hosted.md) ----

	private async hostedSection(c: Ctx, users: User[]): Promise<Html> {
		if (!this.hosted.enabled) {
			return html`<section class="card" data-admin-hosted>
				<h2>Hosted machines</h2>
				<p class="muted">Not set up on this gateway: it needs WHC_PROVISIONER, and for AWS WHC_HOSTED_ACCOUNT and WHC_HOSTED_IMAGE (docs/hosted.md).</p>
			</section>`;
		}
		const names = new Map(users.map((u) => [u.id, u.name]));
		const machines = await this.hosted.list();
		const paired = (deviceId: string | null) =>
			!deviceId ? 'not paired yet' : this.hub.isOnline(deviceId) ? 'paired, online' : 'paired, offline';
		const drainBlocked = (m: HostedMachine) => !!this.hosted.drainBlocker(m);
		const stepup = this.stepupMode(c);
		return html`<section class="card" data-admin-hosted>
			<h2>Hosted machines</h2>
			<p class="muted small">A VM we run for someone, from the golden image. It pairs itself and shows up in their machines.</p>
			<form method="post" action="/admin/hosted" class="grid-form" data-stepup-form="${stepup}">
				<input type="hidden" name="requestId" value="${crypto.randomUUID()}">
				<label>For <select name="userId">${users.filter((u) => !u.disabled_at).map((u) => html`<option value="${u.id}" ${u.id === c.auth!.user.id ? 'selected' : ''}>${u.name}</option>`)}</select></label>
				<label>Size <select name="size">${Object.entries(SIZES).map(([k, z]) => html`<option value="${k}">${z.label}: ${z.vcpu} vCPU, ${z.memoryGb} GB, ${z.diskGb} GB disk</option>`)}</select></label>
				<label>Name <input name="name" maxlength="40" placeholder="Hosted machine"></label>
				<label>Agent <select name="choice">${readyChoices().map((o) => html`<option value="${o.value}">${o.label}</option>`)}</select></label>
				<input type="hidden" name="stepup" value="">
				<button class="primary">Create hosted machine</button>
			</form>
			${machines.length
				? html`<table class="log"><thead><tr><th>Created</th><th>For</th><th>Name</th><th>Size</th><th>State</th><th>Machine</th><th></th></tr></thead>
				<tbody>${machines.map(
					(m) => html`<tr data-hosted-machine="${m.id}"><td>${ago(m.created_at)}</td><td>${names.get(m.user_id) ?? '?'}</td><td>${m.name}</td><td>${m.size}</td>
					<td>${m.state}${m.state === 'failed' && m.stop_reason ? html`<div class="small error">${m.stop_reason}</div>${neverPairedNote(m)}` : ''}
						${m.state === 'running' && drainBlocked(m) ? html`<div class="small warn">Stop unavailable until Firstmate reports a fresh, drained work state.</div>` : ''}
						${m.pending_device_key && !m.trusted_device_at ? html`<div class="small warn">${m.pending_trust_mode === 'provider' && m.provider_identity_at
							? 'Provider identity verified. Check this key on the instance console:'
							: `Provider signature unavailable. Check instance ${m.instance_id ?? 'unknown'} and this key directly in the AWS console:`} <code>${fingerprint(m.pending_device_key)}</code></div>
							<form method="post" action="/admin/hosted/${m.id}/trust" data-stepup-form="${stepup}"><label>Checked fingerprint <input name="fingerprint" required autocomplete="off" spellcheck="false"></label>${m.pending_trust_mode === 'fingerprint-fallback' || !m.provider_identity_at ? html`<label><input type="checkbox" name="fingerprintFallback" value="1" required> I checked the instance id and device key in the AWS console; use the explicit fingerprint fallback.</label>` : ''}<input type="hidden" name="stepup" value=""><button class="link">Confirm checked key</button></form>` : ''}</td>
					<td>${paired(m.device_id)}${m.instance_id ? html`<div class="small mono">${m.instance_id}</div>` : ''}</td>
					<td>${m.state === 'stopped' ? html`<form method="post" action="/admin/hosted/${m.id}/start"><button class="link">Start</button></form>` : ''}
					${!pairing(m) && !drainBlocked(m) && (m.state === 'running' || m.state === 'starting' || m.state === 'provisioning') ? html`<form method="post" action="/admin/hosted/${m.id}/stop"><button class="link">Stop</button></form>` : ''}
					${m.state === 'deleting' ? '' : html`<form method="post" action="/admin/hosted/${m.id}/delete" data-stepup-form="${stepup}" data-confirm="Delete ${m.name}? Its VM and disk are deleted for good, and it is removed from ${names.get(m.user_id) ?? 'its owner'}'s machines."><input type="hidden" name="stepup" value=""><button class="link danger">Delete</button></form>`}</td></tr>`
				)}</tbody></table>`
				: html`<p class="muted">None yet.</p>`}
		</section>`;
	}

	private async adminCreateHosted(c: Ctx, body: Record<string, unknown>) {
		if (!this.hosted.enabled) return this.message(c, 404, 'Not set up', 'Hosted machines are not set up on this gateway.');
		const owner = await this.store.getUser(String(body.userId ?? ''));
		if (!owner || owner.disabled_at) return this.message(c, 400, 'Pick a user', 'A hosted machine needs the account it is for.');
		if (!isSize(body.size)) return this.message(c, 400, 'Pick a size', 'Choose small, medium or large.');
		const name = String(body.name ?? '').trim() || `Hosted ${SIZES[body.size].label.toLowerCase()}`;
		const [agent, pay] = String(body.choice ?? '').split(' ');
		const input = Hosted.check({ name, size: body.size, region: this.hosted.region, plan: 'auto', crew: 'first', ...(agent ? { agent, pay } : {}) }, this.hosted.region);
		if (typeof input === 'string') return this.message(c, 400, 'Not created', input);
		if (!(await this.stepup(c, body, `create a hosted machine for ${owner.name}`))) return;
		let m: HostedMachine;
		try {
			m = await this.hosted.create(owner, input, typeof body.requestId === 'string' ? body.requestId : crypto.randomUUID(), { by: 'operator' });
		} catch (err) {
			if (err instanceof HostedError) return this.message(c, 502, 'Could not create the machine', err.message);
			throw err;
		}
		await this.store.audit('hosted.created', { userId: owner.id, ip: c.ip, detail: { machine: m.name, size: m.size, region: m.region, plan: m.plan, by: c.auth!.user.id } });
		this.redirect(c, '/admin');
	}

	private async adminHostedTrust(c: Ctx, id: string, body: Record<string, unknown>) {
		const machine = await this.store.getHosted(id);
		if (!machine || machine.state === 'deleted' || !machine.pending_device_key) return this.message(c, 404, 'Not found', 'There is no pending machine key to confirm.');
		const expected = fingerprint(machine.pending_device_key);
		if (String(body.fingerprint ?? '').trim() !== expected) return this.message(c, 409, 'Key not confirmed', 'The entered fingerprint does not match the pending provider-attested device key.');
		if (!(await this.stepup(c, body, `confirm machine key ${expected}`))) return;
		const fingerprintFallbackConfirmed = body.fingerprintFallback === '1';
		if (!(await this.hosted.confirmProvisioningKey(machine, expected, c.auth!.user.id, fingerprintFallbackConfirmed))) return this.message(c, 409, 'Key not confirmed', 'The pending key changed, the provider proof is unavailable, or the explicit fingerprint fallback was not confirmed. Reload the admin page and check again.');
		await this.store.audit('hosted.first_boot_trusted', { userId: machine.user_id, ip: c.ip, detail: { machine: machine.name, fingerprint: expected, trustMode: machine.pending_trust_mode, confirmedBy: c.auth!.user.id } });
		this.redirect(c, '/admin');
	}

	private async adminHostedAction(c: Ctx, id: string, action: string, body: Record<string, unknown>) {
		const m = await this.store.getHosted(id);
		if (!m || m.state === 'deleted') return this.message(c, 404, 'Not found', 'There is no such hosted machine.');
		const audit = (kind: string) =>
			this.store.audit(kind, { userId: m.user_id, deviceId: m.device_id, ip: c.ip, detail: { machine: m.name, by: c.auth!.user.id } });
		try {
			if (action === 'start') {
				await this.hosted.start(m);
				await audit('hosted.started');
			} else if (action === 'stop') {
				await this.hosted.stop(m, 'user');
				await audit('hosted.stopped');
			} else {
				if (!(await this.stepup(c, body, `delete ${m.name}`))) return;
				await this.hosted.remove(m);
				await audit('hosted.deleted');
			}
		} catch (err) {
			if (err instanceof HostedError) return this.message(c, 409, `Could not ${action} the machine`, err.message);
			return this.message(c, 502, `Could not ${action} the machine`, (err as Error).message);
		}
		this.redirect(c, '/admin');
	}

	private async adminRevokeInvite(c: Ctx, id: string) {
		await this.store.revokeInvite(id);
		await this.store.audit('invite.revoked', { userId: c.auth!.user.id, ip: c.ip, detail: { invite: id } });
		this.redirect(c, '/admin');
	}

	private async adminUser(c: Ctx, id: string, action: string) {
		if (id === c.auth!.user.id) return this.redirect(c, '/admin');
		await this.store.setUserDisabled(id, action === 'disable');
		if (action === 'disable') {
			await this.store.endAllSessions(id);
			await this.relay.endSessions({ userId: id }, 'user_disabled', c.ip);
			this.mateLink?.endUser(id);
		}
		await this.store.audit(action === 'disable' ? 'account.disabled' : 'account.enabled', { userId: id, ip: c.ip, detail: { by: c.auth!.user.id } });
		this.redirect(c, '/admin');
	}
}

/** A passkey's fingerprint as machines show it (protocol.md §2.1), when they can pin it. */
function fingerprintOf(p: Passkey): Html | '' {
	const pin = pinnable(p);
	return pin ? html`<div class="small mono" data-passkey-fingerprint>${passkeyFingerprint(pin.publicKey)}</div>` : '';
}

/** Whether the machine itself checks each session (protocol.md §6.6), in words. */
function sessionChecks(link: DeviceLink): string {
	if (link.verifiesSessions) return `Checked by the machine: it trusts ${link.pins.length} passkey${link.pins.length > 1 ? 's' : ''}`;
	if (link.protocol < 2) return 'Not checked by the machine. Update its Wheelhouse to have it check each session.';
	return 'Not checked by the machine: it was paired before machines checked sessions. Pair it again to turn that on.';
}

/**
 * A machine's trusted passkeys against the account's: a change waiting for approval on the machine,
 * what the user last decided there, and when they differ, what differs and the way to update them.
 */
function pinsStatus(d: Device, link: DeviceLink, passkeyIds: Set<string>): Html | '' {
	if (link.pendingPins && Date.now() - link.pendingPins.at < PENDING_PINS_MS) {
		return html`<div class="waiting" data-pins-pending>
			<p><strong>Waiting for approval on the machine.</strong> Open Wheelhouse on ${d.name} and approve the new passkeys; it shows their fingerprints. Asked ${ago(link.pendingPins.at)}.</p>
		</div>`;
	}
	const decided = link.pinsDecision
		? html`<p class="small" data-pins-decided>${link.pinsDecision.approved ? (link.pinsDecision.reason === 'signed' ? 'Updated with your passkey' : 'Approved on the machine') : link.pinsDecision.reason === 'rejected' ? 'Rejected on the machine' : `Not approved on the machine (${link.pinsDecision.reason})`} ${ago(link.pinsDecision.at)}.</p>`
		: '';
	const gone = link.pins.filter((id) => !passkeyIds.has(id)).length;
	const missing = [...passkeyIds].filter((id) => !link.pins.includes(id)).length;
	if (!gone && !missing) return decided;
	const what = [
		missing ? `${missing} of your passkeys ${missing > 1 ? 'are' : 'is'} not trusted by it yet` : '',
		gone ? `it still trusts ${gone} passkey${gone > 1 ? 's' : ''} you removed` : ''
	].filter(Boolean);
	return html`<div class="warning" data-pins-differ>
		<p><strong>${d.name}'s trusted passkeys are out of date:</strong> ${what.join(', and ')}. Sign with a passkey it trusts to ask for your current ones. A machine that can takes a change that only adds passkeys at once; otherwise you approve it on the machine itself.</p>
		${decided}
		<form method="post" action="/machines/${d.id}/pins" data-sign-pins><button>Update trusted passkeys</button></form>
	</div>`;
}

/**
 * A machine that has connected with a sealed origin gets no relay session from the gateway from then
 * on (protocol.md §12.7): it signs the user in on its own origin, which the gateway can't read.
 */
function sealedOriginRefusal(d: Device): string {
	return `${d.name} serves its own encrypted address, so the gateway no longer opens a relay to it.`;
}

/** Why a machine gave no challenge. */
function noChallenge(d: Device, reply: Record<string, unknown> | undefined): string {
	return `${d.name} didn't give a challenge to sign${typeof reply?.error === 'string' ? `: ${reply.error.slice(0, 200)}` : '.'}`;
}

/** The client's session key to bind an Open to, when the machine binds sessions (§11.2). */
function sessionClientKey(link: DeviceLink, body: Record<string, unknown>): string | undefined {
	return link.features.includes('session-bind') && isE2EClientKey(body.clientKey) ? body.clientKey : undefined;
}

/** Admin's tabs: the overview with invites and users, and who is connected now. */
function adminTabs(current: 'overview' | 'connected'): Html {
	const tab = (key: typeof current, href: string, label: string) => html`<a href="${href}"${key === current ? raw(' aria-current="page"') : ''}>${label}</a>`;
	return html`<nav class="tabs subtabs" aria-label="Admin">${tab('overview', '/admin', 'Overview')}${tab('connected', '/admin/connected', 'Connected now')}</nav>`;
}

/** What an Open's passkey ceremony is for: this user's session, machine, relay session and client key. */
function openCeremony(session: Session, device: Device, sessionId: string, clientKey: string | undefined): string {
	return `open:${session.id}:${device.id}:${sessionId}${clientKey ? `:${clientKey}` : ''}`;
}

/** Why a machine refused a signature. */
function refusal(reply: Record<string, unknown> | undefined): string {
	return typeof reply?.reason === 'string' && reply.reason ? reply.reason.slice(0, 200) : 'no answer';
}

/** The path of a same-origin page that sent this request, to go back to it. */
function refererPath(req: IncomingMessage): string | undefined {
	try {
		const ref = new URL(String(req.headers.referer ?? ''));
		return ref.pathname.startsWith('/') && !ref.pathname.startsWith('//') ? ref.pathname : undefined;
	} catch {
		return undefined;
	}
}

/** Loopback, private, link-local and CGNAT ranges, IPv4 and IPv6. */
export function isPrivateIp(ip: string): boolean {
	const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(ip);
	if (m) {
		const [x, y] = [Number(m[1]), Number(m[2])];
		return x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127) || x === 0;
	}
	const v6 = ip.toLowerCase();
	return v6 === '::1' || v6 === '::' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
}

function expand6(ip: string): string[] {
	const [head, tail] = ip.split('::');
	const h = head ? head.split(':') : [];
	const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
	const fill = tail !== undefined ? Array(Math.max(0, 8 - h.length - t.length)).fill('0') : [];
	return [...h, ...fill, ...t].map((x) => x.toLowerCase().padStart(4, '0'));
}

/** The machine an audit row names in its detail (hosted machines' rows do), if any. */
function machineNamed(detail: string): string | undefined {
	try {
		const m = (JSON.parse(detail) as Record<string, unknown>).machine;
		return typeof m === 'string' ? m : undefined;
	} catch {
		return undefined;
	}
}

function describe(detail: string): string {
	try {
		const d = JSON.parse(detail) as Record<string, unknown>;
		return Object.entries(d)
			.filter(([k]) => k !== 'session' && k !== 'pairing' && k !== 'invite')
			.map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
			.join(' ');
	} catch {
		return '';
	}
}

