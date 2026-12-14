// Full control-plane deployment settings are documented in docs/deploy.md.

import { BRAND } from './brand.js';
import type { GithubConfig } from './github.js';
import { GOOGLE_ISSUER, googleOidc, oidcIssuer, type OidcConfig } from './oidc.js';
import type { MailConfig } from './mail.js';
import { wheelhouseReleaseFromEnv, type WheelhouseRelease } from './hosted/release.js';
import { DEFAULT_REGION } from './hosted/catalog.js';
import type { KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { awsInstanceIdentityKey } from './hosted/aws-identity.js';

export interface HostedConfig {
	roleArn: string;
	profile?: string;
	region: string;
	imageId: string;
	sshKeyName?: string;
	network?: { subnetId: string; securityGroupId: string };
	identityKey?: KeyObject;
}

/**
 * Gateway-wide ceilings on hosted machines, checked before any fleet's own limits (docs/hosted.md,
 * "Gateway limits"): how many may run at once, and what they may cost together this month.
 */
export interface HostedLimits {
	/** Running machines, counting those still coming up (WHC_HOSTED_MAX_MACHINES). */
	maxMachines?: number;
	/** US dollars this month, at the catalogue's prices (WHC_HOSTED_MONTHLY_BUDGET). */
	monthlyBudget?: number;
}

export interface NativeMtlsConfig {
	caDirectory: string;
	host: string;
	port: number;
	serverCertificate: string;
	serverKey: string;
}

export interface Config {
	deploymentMode: 'self-hosted' | 'managed';
	port: number;
	scheme: 'http' | 'https';
	controlHost: string;
	/** ':8787' when the browser-facing URLs carry a port, '' otherwise. */
	portSuffix: string;
	relayDomain: string;
	rpId: string;
	rpName: string;
	databaseUrl?: string;
	pgliteDir?: string;
	/** SQLite through node:sqlite, in this file (WHC_SQLITE_FILE), when there is no databaseUrl. */
	sqliteFile?: string;
	trustProxy: boolean;
	/** Optional separate native HTTPS/WSS listener; the browser-facing listener remains unchanged. */
	nativeMtls?: NativeMtlsConfig;
	/**
	 * Where this build's source is (WHC_SOURCE_URL), offered to every user at /source. Release images
	 * set it to their exact source revision.
	 */
	sourceUrl?: string;
	provisioner?: 'local' | 'aws';
	version: string;
	/** Set when provisioner is 'aws'. */
	hosted?: HostedConfig;
	/** The operator's circuit breaker across every fleet; each unset is no limit. */
	hostedLimits: HostedLimits;
	wheelhouseRelease?: WheelhouseRelease;
	/**
	 * Signing in with GitHub. Each way of signing in is on when its settings are set, any number of
	 * them at once, or only those WHC_SIGNIN lists (docs/deploy.md, "Sign-in methods"); with none,
	 * nobody can sign in.
	 */
	github?: GithubConfig;
	/** Signing in with Google (WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET): OpenID Connect at accounts.google.com. */
	google?: OidcConfig;
	/**
	 * Single sign-on with the gateway's own OpenID Connect provider (WHC_OIDC_ISSUER and
	 * WHC_OIDC_CLIENT_ID): self-hosted only.
	 */
	oidc?: OidcConfig;
	/**
	 * Signing in with an email address and a password (WHC_PASSWORD_SIGNIN=1, or `password` in
	 * WHC_SIGNIN), confirmed by a link mailed to it: needs `mail`.
	 */
	passwordSignin: boolean;
	/** Signing in with a one-time link mailed to an email address (`magic-link` in WHC_SIGNIN): needs `mail`. */
	magicLinkSignin?: boolean;
	/** Why a way of signing in WHC_SIGNIN lists is off: its settings are missing. Each is a startup warning. */
	signinOff?: string[];
	/** How the gateway sends mail (WHC_SMTP_HOST and the rest, or WHC_MAIL=log on a local preview). Unset, it sends none. */
	mail?: MailConfig;
	/**
	 * Domains whose verified email addresses may make an account without an invite
	 * (WHC_SIGNUP_DOMAINS), from any way of signing in. Unset, only invites and WHC_GITHUB_ALLOW do.
	 */
	signupDomains?: string[];
	/**
	 * Who may make an account without an invite (WHC_SIGNUP; design.md, "Accounts and sign-in"):
	 * `open`, anyone signed in with a verified email; `allowlist`, the GitHub logins in
	 * WHC_GITHUB_ALLOW or the domains in WHC_SIGNUP_DOMAINS; `invite`, nobody. Invites work in every
	 * mode, whichever way their owner signs in.
	 */
	signup: SignupMode;
	/**
	 * Whether what confirms a machine action needs a passkey (WHC_PASSKEYS; design.md, "Step-up before
	 * opening a machine"): `required`, the default; or `optional`, where signing in within the last
	 * 15 minutes, with any way of signing in, confirms it too, and an account can be made without one.
	 */
	passkeys: PasskeysMode;
	/**
	 * A local preview only (refused on an https gateway): more host names the control plane answers
	 * on (WHC_DEV_HOSTS), such as `localhost`, the Host a Wheelhouse relay forwards a preview with
	 * (protocol.md §6.3), beside the 127.0.0.1 a local Wheelhouse frames.
	 */
	devHosts?: string[];
	/**
	 * A local preview only (refused on an https gateway): origins that may frame the pages
	 * (WHC_DEV_FRAME_ANCESTORS), such as a local Wheelhouse. A relayed request's own Wheelhouse
	 * origin may then frame it too. Unset, nothing may ('none').
	 */
	devFrameAncestors?: string[];
	/** Docket Cloud for teams; 'local' stands one in. Unset, teams have no Docket. */
	docket?: { url: string; org: string; masterKey: string } | 'local';
	/** Why the Docket Cloud settings were refused, leaving Docket off; logged at startup. */
	docketError?: string;
	/** Demo people and a demo team (WHC_DEMO=1): a loopback http preview only. */
	demo: boolean;
	/**
	 * The parts of the app shown as coming soon to everyone but the gateway's admins
	 * (WHC_COMING_SOON): their pages say so and do nothing else. Empty when unset.
	 */
	comingSoon: ReadonlySet<SoonArea>;
	/**
	 * Fleetyard v1 (WHC_CONSOLE=v1, docs/design.md, "Fleetyard v1"): the console is Account, Fleets and
	 * Admin only, and every other page goes to Account. Unset, the console is as it was.
	 */
	console?: 'v1';
	/**
	 * Certificates for machine-terminated origins (protocol.md §12.2): the ACME CA, the account key file
	 * and the DNS zone the challenge records go in. Unset, the gateway doesn't take `sealed-origin`.
	 */
	originCerts?: OriginCertsConfig;
	/** The TLS listener browsers reach machines' own origins through (protocol.md §12.3); on with `originCerts`. */
	sealedOrigin?: SealedOriginConfig;
	/** The capture host events come in on (docs/events.md); unset, the gateway takes no events. */
	hooks?: HooksConfig;
}

export interface HooksConfig {
	/** WHC_HOOKS_HOST: its own host name, such as `hooks.<GATEWAY host>`, never the control host. */
	host: string;
	/** WHC_HOOKS_SEAL_KEY: what each event source's secret is sealed with in the database; only the gateway holds it. */
	sealKey: string;
}

export interface SealedOriginConfig {
	/** WHC_SEALED_ORIGIN_HOST and WHC_SEALED_ORIGIN_PORT: where the listener listens (0.0.0.0:8443). */
	host: string;
	port: number;
	/**
	 * WHC_SEALED_ORIGIN_PUBLIC_PORT: the port browsers reach it on, through the TCP passthrough in
	 * front (443). Machine origins carry it when it isn't 443.
	 */
	publicPort: number;
	/**
	 * WHC_SEALED_ORIGIN_PROXY_PROTOCOL=1: the passthrough in front sends a PROXY protocol header with
	 * the browser's address, and the listener takes no connection without one.
	 */
	proxyProtocol: boolean;
}

export interface OriginCertsConfig {
	/** WHC_ACME_DIRECTORY: the CA's ACME directory URL. */
	acmeDirectory: string;
	/** WHC_ACME_ACCOUNT_KEY_FILE: the ACME account's ECDSA P-256 key (PEM); made with mode 0600 if missing. */
	acmeAccountKeyFile: string;
	/** WHC_ACME_CONTACT: the account's contact, e.g. mailto:ops@example.net. */
	acmeContact?: string;
	/** WHC_ROUTE53_ZONE_ID: the Route 53 hosted zone that holds `m.<GATEWAY host>`. */
	route53ZoneId: string;
}

export type SignupMode = 'open' | 'allowlist' | 'invite';
export type PasskeysMode = 'required' | 'optional';

export const VERSION = '0.1.0';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
	const production = env.NODE_ENV === 'production';
	const deploymentMode = env.WHC_DEPLOYMENT_MODE ?? (production ? undefined : 'self-hosted');
	if (deploymentMode !== 'self-hosted' && deploymentMode !== 'managed') {
		throw new Error('WHC_DEPLOYMENT_MODE must be self-hosted or managed');
	}
	const url = publicOrigin(env.WHC_PUBLIC_URL);
	if (production && url.protocol !== 'https:') throw new Error('WHC_PUBLIC_URL must use HTTPS in production');
	const controlHost = url.hostname.toLowerCase();
	const relayDomain = (env.WHC_RELAY_DOMAIN ?? controlHost).toLowerCase();
	if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(relayDomain) && env.WHC_RELAY_DOMAIN !== undefined) {
		throw new Error('WHC_RELAY_DOMAIN must be a host name');
	}
	const docket = docketConfig(env);
	const mail = mailConfig(env, url);
	const signin = signinConfig(env, deploymentMode, mail);
	return {
		deploymentMode,
		port: Number(env.PORT ?? 3000),
		scheme: url.protocol === 'https:' ? 'https' : 'http',
		controlHost,
		portSuffix: url.port ? `:${url.port}` : '',
		relayDomain,
		rpId: controlHost,
		rpName: env.WHC_BRAND_NAME?.trim() || BRAND.name,
		databaseUrl: env.DATABASE_URL || undefined,
		pgliteDir: env.WHC_PGLITE_DIR || undefined,
		sqliteFile: env.WHC_SQLITE_FILE || undefined,
		trustProxy: env.WHC_TRUST_PROXY === '1',
		nativeMtls: nativeMtlsConfig(env),
		originCerts: originCertsConfig(env),
		sealedOrigin: sealedOriginConfig(env),
		hooks: hooksConfig(env, controlHost),
		sourceUrl: sourceUrl(env),
		provisioner: provisionerKind(env.WHC_PROVISIONER),
		version: VERSION,
		hosted: env.WHC_PROVISIONER === 'aws' ? hostedConfig(env, deploymentMode) : undefined,
		hostedLimits: hostedLimits(env),
		wheelhouseRelease: wheelhouseReleaseFromEnv(env),
		...signin,
		mail,
		signupDomains: signupDomains(env),
		signup: signupMode(env, deploymentMode),
		passkeys: passkeysMode(env),
		devHosts: devList(env, 'WHC_DEV_HOSTS', url.protocol, /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/, 'a host name')?.map((h) => h.toLowerCase()),
		devFrameAncestors: devList(env, 'WHC_DEV_FRAME_ANCESTORS', url.protocol, ORIGIN, 'an origin'),
		docket: docket.docket,
		docketError: docket.error,
		demo: demoMode(env, url),
		comingSoon: comingSoon(env),
		console: consoleMode(env)
	};
}

/** WHC_CONSOLE: `v1` for Fleetyard v1's console; unset or `classic` for the console as it was. */
function consoleMode(env: NodeJS.ProcessEnv): 'v1' | undefined {
	const v = (env.WHC_CONSOLE ?? '').trim().toLowerCase();
	if (!v || v === 'classic') return undefined;
	if (v === 'v1') return 'v1';
	throw new Error(`WHC_CONSOLE may be v1 or classic, not '${v}'`);
}

/** The parts of the app WHC_COMING_SOON may hold back: Teams (with their knowledge, reviews and chat), Events and Billing. */
export const SOON_AREAS = ['teams', 'events', 'billing'] as const;
export type SoonArea = (typeof SOON_AREAS)[number];

/** WHC_COMING_SOON: areas, separated by commas or spaces. */
function comingSoon(env: NodeJS.ProcessEnv): ReadonlySet<SoonArea> {
	const areas = (env.WHC_COMING_SOON ?? '').split(/[\s,]+/).filter(Boolean).map((a) => a.toLowerCase());
	for (const a of areas) {
		if (!(SOON_AREAS as readonly string[]).includes(a)) throw new Error(`WHC_COMING_SOON may name ${SOON_AREAS.join(', ')}, not '${a}'`);
	}
	return new Set(areas as SoonArea[]);
}

function publicOrigin(value: string | undefined): URL {
	const error = 'WHC_PUBLIC_URL must be an explicit HTTP(S) origin';
	const ipv6Origin = /^https?:\/\/\[[a-f\d:]+\](?::\d{1,5})?\/?$/i;
	if (!value || (!ORIGIN.test(value.replace(/\/$/, '')) && !ipv6Origin.test(value))) {
		throw new Error(error);
	}
	try {
		return new URL(value);
	} catch {
		throw new Error(error);
	}
}

/** What the gateway says at startup about what it runs without: each is a working gateway missing a feature. */
export function startupWarnings(config: Config): string[] {
	const warnings: string[] = [];
	warnings.push(...(config.signinOff ?? []));
	if (!config.github && !config.google && !config.oidc && !config.passwordSignin && !config.magicLinkSignin) {
		warnings.push(
			'no way to sign in: set up GitHub (WHC_GITHUB_CLIENT_ID and WHC_GITHUB_CLIENT_SECRET), Google (WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET), an OpenID Connect provider (WHC_OIDC_ISSUER and WHC_OIDC_CLIENT_ID) or email (WHC_PASSWORD_SIGNIN=1, or password or magic-link in WHC_SIGNIN, with mail)'
		);
	}
	if (config.signup === 'invite' && (config.github?.allow.size || config.signupDomains?.length)) {
		warnings.push('WHC_GITHUB_ALLOW and WHC_SIGNUP_DOMAINS are ignored with WHC_SIGNUP=invite: only invites make accounts');
	}
	if (config.passkeys === 'optional') {
		warnings.push(
			'passkeys are optional (WHC_PASSKEYS=optional): signing in within the last 15 minutes, with any way of signing in, approves computers, opens remote access and confirms every other machine action, so a stolen sign-in session can do all of that too'
		);
	}
	if (!config.sourceUrl) warnings.push('no source link (WHC_SOURCE_URL): /source cannot offer users the source of this build');
	if (!config.docket && !config.docketError) warnings.push('Docket is not connected (WHC_DOCKET_URL, WHC_DOCKET_ORG and WHC_DOCKET_MASTER_KEY are unset): teams get no Docket and no dev portal');
	return warnings;
}

/** Settings the gateway refused at startup but runs without, each a feature left off until it is fixed. */
export function startupErrors(config: Config): string[] {
	return config.docketError ? [`Docket is off, its settings are wrong: ${config.docketError}. Teams get no Docket and no dev portal until they are fixed`] : [];
}

/** The source link /source redirects to: an http(s) URL without credentials. */
export function sourceUrl(env: NodeJS.ProcessEnv): string | undefined {
	const value = env.WHC_SOURCE_URL?.trim();
	if (!value) return undefined;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error('WHC_SOURCE_URL must be an http(s) URL');
	}
	if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) throw new Error('WHC_SOURCE_URL must be an http(s) URL');
	return url.href;
}

function originCertsConfig(env: NodeJS.ProcessEnv): OriginCertsConfig | undefined {
	const acmeDirectory = env.WHC_ACME_DIRECTORY?.trim();
	const acmeAccountKeyFile = env.WHC_ACME_ACCOUNT_KEY_FILE?.trim();
	const route53ZoneId = env.WHC_ROUTE53_ZONE_ID?.trim();
	const acmeContact = env.WHC_ACME_CONTACT?.trim() || undefined;
	if (!acmeDirectory && !acmeAccountKeyFile && !route53ZoneId) return undefined;
	if (!acmeDirectory || !acmeAccountKeyFile || !route53ZoneId) {
		throw new Error('machine origin certificates need WHC_ACME_DIRECTORY, WHC_ACME_ACCOUNT_KEY_FILE and WHC_ROUTE53_ZONE_ID together');
	}
	if (new URL(acmeDirectory).protocol !== 'https:') throw new Error('WHC_ACME_DIRECTORY must use HTTPS');
	return { acmeDirectory, acmeAccountKeyFile, route53ZoneId, ...(acmeContact ? { acmeContact } : {}) };
}

/**
 * The listener for machines' own origins (protocol.md §12.3): on whenever the gateway issues their
 * certificates, since a machine that takes `sealed-origin` serves only through it.
 */
function sealedOriginConfig(env: NodeJS.ProcessEnv): SealedOriginConfig | undefined {
	const settings = ['WHC_SEALED_ORIGIN_HOST', 'WHC_SEALED_ORIGIN_PORT', 'WHC_SEALED_ORIGIN_PUBLIC_PORT', 'WHC_SEALED_ORIGIN_PROXY_PROTOCOL'];
	if (!env.WHC_ACME_DIRECTORY?.trim()) {
		const set = settings.find((name) => env[name]?.trim());
		if (set) throw new Error(`${set} needs the machine origin certificate settings (WHC_ACME_DIRECTORY and the rest)`);
		return undefined;
	}
	const port = (name: string, fallback: number) => {
		const value = Number(env[name]?.trim() || fallback);
		if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} must be a port from 1 to 65535`);
		return value;
	};
	const listen = port('WHC_SEALED_ORIGIN_PORT', 8443);
	if (listen === Number(env.PORT ?? 3000)) throw new Error('WHC_SEALED_ORIGIN_PORT must differ from PORT');
	if (env.WHC_NATIVE_MTLS_CA_DIR?.trim() && listen === Number(env.WHC_NATIVE_MTLS_PORT?.trim() || 3443)) throw new Error('WHC_SEALED_ORIGIN_PORT must differ from WHC_NATIVE_MTLS_PORT');
	const proxy = env.WHC_SEALED_ORIGIN_PROXY_PROTOCOL?.trim() ?? '';
	if (!['', '0', '1'].includes(proxy)) throw new Error('WHC_SEALED_ORIGIN_PROXY_PROTOCOL must be 1 or 0');
	return { host: env.WHC_SEALED_ORIGIN_HOST?.trim() || '0.0.0.0', port: listen, publicPort: port('WHC_SEALED_ORIGIN_PUBLIC_PORT', 443), proxyProtocol: proxy === '1' };
}

/**
 * The capture host (docs/events.md, "The capture host"): on with both settings. Its host name is
 * its own, so the control plane's cookies are never sent to it.
 */
function hooksConfig(env: NodeJS.ProcessEnv, controlHost: string): HooksConfig | undefined {
	const host = env.WHC_HOOKS_HOST?.trim().toLowerCase();
	const sealKey = env.WHC_HOOKS_SEAL_KEY?.trim();
	if (!host && !sealKey) return undefined;
	if (!host || !sealKey) throw new Error('events need WHC_HOOKS_HOST and WHC_HOOKS_SEAL_KEY together');
	if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) throw new Error('WHC_HOOKS_HOST must be a host name');
	if (host === controlHost) throw new Error('WHC_HOOKS_HOST must differ from the WHC_PUBLIC_URL host');
	if (sealKey.length < 32) throw new Error('WHC_HOOKS_SEAL_KEY must be at least 32 characters');
	return { host, sealKey };
}

/**
 * The separate native mTLS listener (protocol.md §11.5), off unless its CA directory and server
 * certificate and key are all set. The CA directory is writable: issued certificates are recorded there.
 */
function nativeMtlsConfig(env: NodeJS.ProcessEnv): NativeMtlsConfig | undefined {
	const caDirectory = env.WHC_NATIVE_MTLS_CA_DIR?.trim();
	const serverCertificate = env.WHC_NATIVE_MTLS_CERT_FILE?.trim();
	const serverKey = env.WHC_NATIVE_MTLS_KEY_FILE?.trim();
	const portSetting = env.WHC_NATIVE_MTLS_PORT?.trim();
	const hostSetting = env.WHC_NATIVE_MTLS_HOST?.trim();
	if (!caDirectory && !serverCertificate && !serverKey && !portSetting && !hostSetting) return undefined;
	if (!caDirectory || !serverCertificate || !serverKey) {
		throw new Error('native mTLS needs WHC_NATIVE_MTLS_CA_DIR, WHC_NATIVE_MTLS_CERT_FILE and WHC_NATIVE_MTLS_KEY_FILE together');
	}
	const port = Number(portSetting || 3443);
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WHC_NATIVE_MTLS_PORT must be a port from 1 to 65535');
	if (port === Number(env.PORT ?? 3000)) throw new Error('WHC_NATIVE_MTLS_PORT must differ from PORT');
	return { caDirectory, host: hostSetting || '0.0.0.0', port, serverCertificate, serverKey };
}

function hostedLimits(env: NodeJS.ProcessEnv): HostedLimits {
	const limit = (name: string, shape: RegExp, what: string) => {
		const value = env[name]?.trim();
		if (!value) return undefined;
		if (!shape.test(value) || !(Number(value) > 0)) throw new Error(`${name} must be ${what}`);
		return Number(value);
	};
	return {
		maxMachines: limit('WHC_HOSTED_MAX_MACHINES', /^\d+$/, 'a whole number of machines above 0'),
		monthlyBudget: limit('WHC_HOSTED_MONTHLY_BUDGET', /^\d+(\.\d{1,2})?$/, 'an amount of US dollars above 0, such as 3000')
	};
}

/** A wrong Docket Cloud setting leaves Docket off rather than stopping the gateway (and every machine's relay with it). */
function docketConfig(env: NodeJS.ProcessEnv): { docket?: Config['docket']; error?: string } {
	if (env.WHC_DOCKET === 'local') return { docket: 'local' };
	if (env.WHC_DOCKET) throw new Error(`WHC_DOCKET must be 'local' or unset, not '${env.WHC_DOCKET}'`);
	const url = env.WHC_DOCKET_URL?.trim();
	const org = env.WHC_DOCKET_ORG?.trim();
	const masterKey = env.WHC_DOCKET_MASTER_KEY?.trim();
	if (!url && !org && !masterKey) return {};
	if (!url || !org || !masterKey) return { error: 'Docket Cloud needs all of WHC_DOCKET_URL, WHC_DOCKET_ORG and WHC_DOCKET_MASTER_KEY' };
	if (!/^https:\/\//.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) return { error: 'WHC_DOCKET_URL must be https (http only for 127.0.0.1 or localhost)' };
	if (!/^[a-z0-9-]{1,64}$/.test(org)) return { error: 'WHC_DOCKET_ORG is not an org slug' };
	return { docket: { url, org, masterKey } };
}

/** Signing in as a demo person skips GitHub and passkeys, so it is refused anywhere but a loopback http preview. */
function demoMode(env: NodeJS.ProcessEnv, url: URL): boolean {
	if (env.WHC_DEMO !== '1') return false;
	const host = url.hostname.toLowerCase();
	const loopback = host === '127.0.0.1' || host === 'localhost' || host.endsWith('.localhost');
	if (url.protocol !== 'http:' || !loopback || env.DATABASE_URL) throw new Error('WHC_DEMO is for a local preview only: an http localhost gateway on PGlite');
	if (env.WHC_DOCKET !== 'local') throw new Error('WHC_DEMO needs WHC_DOCKET=local');
	return true;
}

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

/** A local preview's setting: a list, refused on an https gateway and checked entry by entry. */
function devList(env: NodeJS.ProcessEnv, name: string, protocol: string, shape: RegExp, what: string): string[] | undefined {
	const list = (env[name] ?? '').split(/[\s,]+/).filter(Boolean);
	if (!list.length) return undefined;
	if (protocol === 'https:') throw new Error(`${name} is for a local preview only, not an https gateway`);
	for (const v of list) if (!shape.test(v)) throw new Error(`${name}: ${v} is not ${what}`);
	return list;
}

/** Whether a header's value is an origin (a relayed Wheelhouse's, say), fit for a CSP source list. */
export const isOrigin = (v: unknown): v is string => typeof v === 'string' && ORIGIN.test(v);

function githubConfig(env: NodeJS.ProcessEnv): GithubConfig | undefined {
	const clientId = env.WHC_GITHUB_CLIENT_ID?.trim();
	const clientSecret = env.WHC_GITHUB_CLIENT_SECRET?.trim();
	if (!clientId && !clientSecret) return undefined;
	if (!clientId || !clientSecret) throw new Error('signing in with GitHub needs both WHC_GITHUB_CLIENT_ID and WHC_GITHUB_CLIENT_SECRET');
	const origin = (v: string | undefined, fallback: string) => {
		const u = new URL(v || fallback);
		if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`${v} must be http(s)`);
		return u.origin;
	};
	return {
		clientId,
		clientSecret,
		web: origin(env.WHC_GITHUB_URL, 'https://github.com'),
		api: origin(env.WHC_GITHUB_API, 'https://api.github.com'),
		allow: new Set(
			(env.WHC_GITHUB_ALLOW ?? '')
				.split(',')
				.map((l) => l.trim().toLowerCase())
				.filter(Boolean)
		)
	};
}

/** Single sign-on (WHC_OIDC_*), refused on the managed deployment, which signs in with GitHub, Google or email alone. */
function oidcConfig(env: NodeJS.ProcessEnv, mode: Config['deploymentMode']): OidcConfig | undefined {
	const issuer = env.WHC_OIDC_ISSUER?.trim();
	const clientId = env.WHC_OIDC_CLIENT_ID?.trim();
	const clientSecret = env.WHC_OIDC_CLIENT_SECRET?.trim();
	const name = env.WHC_OIDC_NAME?.trim();
	if (!issuer && !clientId && !clientSecret && !name) return undefined;
	if (mode === 'managed') throw new Error('WHC_OIDC_* is for a self-hosted gateway: the managed deployment signs in with GitHub, Google or email and password only');
	if (!issuer || !clientId) throw new Error('signing in with OpenID Connect needs both WHC_OIDC_ISSUER and WHC_OIDC_CLIENT_ID');
	if (name && name.length > 40) throw new Error('WHC_OIDC_NAME must be at most 40 characters');
	return {
		issuer: oidcIssuer(issuer, 'WHC_OIDC_ISSUER'),
		clientId,
		...(clientSecret ? { clientSecret } : {}),
		name: name || 'SSO'
	};
}

/** Signing in with Google, when its OAuth client is set: a web application client, which always has a secret. */
function googleConfig(env: NodeJS.ProcessEnv): OidcConfig | undefined {
	const clientId = env.WHC_GOOGLE_CLIENT_ID?.trim();
	const clientSecret = env.WHC_GOOGLE_CLIENT_SECRET?.trim();
	if (!clientId && !clientSecret) return undefined;
	if (!clientId || !clientSecret) throw new Error('signing in with Google needs both WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET');
	return googleOidc(clientId, clientSecret);
}

/**
 * How mail is sent: an SMTP relay (WHC_SMTP_HOST, with WHC_MAIL_FROM), or on a local preview only,
 * WHC_MAIL=log, which prints each message instead (it holds sign-in links, so never on a real gateway).
 */
function mailConfig(env: NodeJS.ProcessEnv, url: URL): MailConfig | undefined {
	const host = env.WHC_SMTP_HOST?.trim();
	const from = env.WHC_MAIL_FROM?.trim();
	const kind = env.WHC_MAIL?.trim();
	if (kind && kind !== 'log' && kind !== 'smtp') throw new Error(`WHC_MAIL must be 'smtp', 'log' or unset, not '${kind}'`);
	if (from && (from.length > 200 || /[\r\n]/.test(from) || !/@[^\s@>]+\.[^\s@>]+>?$/.test(from))) throw new Error('WHC_MAIL_FROM must be an address, or Name <address>');
	if (kind === 'log') {
		const h = url.hostname.toLowerCase();
		if (url.protocol !== 'http:' || !(h === '127.0.0.1' || h === 'localhost' || h.endsWith('.localhost'))) throw new Error('WHC_MAIL=log is for a local preview only: an http localhost gateway');
		if (host) throw new Error('WHC_MAIL=log sends nothing: leave WHC_SMTP_HOST unset with it');
		return { kind: 'log', from: from || 'gateway@example.net' };
	}
	const smtpSettings = ['WHC_SMTP_PORT', 'WHC_SMTP_USER', 'WHC_SMTP_PASSWORD', 'WHC_SMTP_TLS'].filter((n) => env[n]?.trim());
	if (!host) {
		if (smtpSettings.length || kind === 'smtp') throw new Error(`${smtpSettings[0] ?? 'WHC_MAIL=smtp'} needs WHC_SMTP_HOST`);
		return undefined;
	}
	if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host)) throw new Error('WHC_SMTP_HOST must be a host name');
	if (!from) throw new Error('sending mail needs WHC_MAIL_FROM, the address it comes from');
	const port = Number(env.WHC_SMTP_PORT?.trim() || 587);
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WHC_SMTP_PORT must be a port from 1 to 65535');
	const tls = env.WHC_SMTP_TLS?.trim();
	if (tls && tls !== '0' && tls !== '1') throw new Error('WHC_SMTP_TLS must be 1 or 0');
	const user = env.WHC_SMTP_USER?.trim();
	const password = env.WHC_SMTP_PASSWORD;
	if (!user !== !password) throw new Error('WHC_SMTP_USER and WHC_SMTP_PASSWORD must be set together');
	return { kind: 'smtp', host, port, secure: tls ? tls === '1' : port === 465, from, ...(user ? { user, password } : {}) };
}

/** WHC_PASSWORD_SIGNIN=1: email and password sign-in, which mails links, so it needs mail. */
function passwordSigninOn(env: NodeJS.ProcessEnv, mail: MailConfig | undefined): boolean {
	const v = env.WHC_PASSWORD_SIGNIN?.trim();
	if (!v || v === '0') return false;
	if (v !== '1') throw new Error('WHC_PASSWORD_SIGNIN must be 1 or 0');
	if (!mail) throw new Error(`WHC_PASSWORD_SIGNIN needs a way to send mail: ${MAIL_SETTINGS}`);
	return true;
}

const MAIL_SETTINGS = 'WHC_SMTP_HOST and WHC_MAIL_FROM (or WHC_MAIL=log on a local preview)';

/** The ways of signing in WHC_SIGNIN may list (docs/deploy.md, "Sign-in methods"). */
export const SIGNIN_METHODS = ['github', 'google', 'oidc', 'password', 'magic-link'] as const;
export type SigninMethod = (typeof SIGNIN_METHODS)[number];

/** WHC_SIGNIN: ways of signing in, separated by commas or spaces; undefined when it is unset or empty. */
export function signinMethods(env: NodeJS.ProcessEnv): ReadonlySet<SigninMethod> | undefined {
	const listed = (env.WHC_SIGNIN ?? '').split(/[\s,]+/).filter(Boolean).map((m) => m.toLowerCase());
	if (!listed.length) return undefined;
	for (const m of listed) {
		if (!(SIGNIN_METHODS as readonly string[]).includes(m)) throw new Error(`WHC_SIGNIN may list ${SIGNIN_METHODS.join(', ')}, not '${m}'`);
	}
	return new Set(listed as SigninMethod[]);
}

/**
 * Which ways of signing in are on. Without WHC_SIGNIN, each whose settings are set, and email and
 * password with WHC_PASSWORD_SIGNIN=1, as before that setting. With it, only those it lists, and the
 * settings of one it leaves out are not read. One it lists without its settings (mail, for the two
 * that send links) is off with a startup warning, so the gateway still starts until they are added.
 */
function signinConfig(
	env: NodeJS.ProcessEnv,
	mode: Config['deploymentMode'],
	mail: MailConfig | undefined
): Pick<Config, 'github' | 'google' | 'oidc' | 'passwordSignin' | 'magicLinkSignin' | 'signinOff'> {
	const methods = signinMethods(env);
	const listed = (m: SigninMethod) => !methods || methods.has(m);
	const oidc = listed('oidc') ? oidcConfig(env, mode) : undefined;
	const google = listed('google') ? googleConfig(env) : undefined;
	if (oidc && google && (oidc.issuer.replace(/\/+$/, '') === GOOGLE_ISSUER || oidc.issuer === 'accounts.google.com')) {
		throw new Error('WHC_OIDC_ISSUER is Google: sign in with Google through WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET instead');
	}
	const github = listed('github') ? githubConfig(env) : undefined;
	if (!methods) return { github, google, oidc, passwordSignin: passwordSigninOn(env, mail), magicLinkSignin: false };
	const off: string[] = [];
	const missing = (m: SigninMethod, what: string, needs: string) => off.push(`${what} is off: WHC_SIGNIN lists ${m}, but it needs ${needs}`);
	if (methods.has('github') && !github) missing('github', 'GitHub sign-in', 'WHC_GITHUB_CLIENT_ID and WHC_GITHUB_CLIENT_SECRET');
	if (methods.has('google') && !google) missing('google', 'Google sign-in', 'WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET');
	if (methods.has('oidc') && !oidc) missing('oidc', 'OpenID Connect sign-in', 'WHC_OIDC_ISSUER and WHC_OIDC_CLIENT_ID');
	if (methods.has('password') && !mail) missing('password', 'Email and password sign-in', `a way to send mail: ${MAIL_SETTINGS}`);
	if (methods.has('magic-link') && !mail) missing('magic-link', 'Email link sign-in', `a way to send mail: ${MAIL_SETTINGS}`);
	if (env.WHC_PASSWORD_SIGNIN?.trim() === '1' && !methods.has('password')) off.push('WHC_PASSWORD_SIGNIN=1 is ignored: WHC_SIGNIN is set and does not list password');
	return { github, google, oidc, passwordSignin: methods.has('password') && !!mail, magicLinkSignin: methods.has('magic-link') && !!mail, signinOff: off };
}

/** WHC_SIGNUP_DOMAINS: domain names, separated by commas or spaces. */
function signupDomains(env: NodeJS.ProcessEnv): string[] | undefined {
	const list = domainList((env.WHC_SIGNUP_DOMAINS ?? '').split(/[\s,]+/).filter(Boolean), 'WHC_SIGNUP_DOMAINS');
	return list.length ? list : undefined;
}

/** Sign-up domains, lower-case and each once; throws naming `what` for one that is not a domain name. */
export function domainList(values: readonly string[], what: string): string[] {
	const list = values.map((d) => d.toLowerCase());
	for (const d of list) if (!DOMAIN.test(d)) throw new Error(`${what}: ${d} is not a domain name`);
	return [...new Set(list)];
}

const DOMAIN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * WHC_SIGNUP, or the deployment's default: open on managed, invite-only when self-hosted (the
 * allow-list instead when WHC_GITHUB_ALLOW or WHC_SIGNUP_DOMAINS is set, as before this setting).
 */
function signupMode(env: NodeJS.ProcessEnv, mode: Config['deploymentMode']): SignupMode {
	const v = env.WHC_SIGNUP?.trim();
	if (v === 'open' || v === 'allowlist' || v === 'invite') return v;
	if (v) throw new Error(`WHC_SIGNUP must be 'open', 'allowlist', 'invite' or unset, not '${v}'`);
	if (mode === 'managed') return 'open';
	return env.WHC_GITHUB_ALLOW?.trim() || env.WHC_SIGNUP_DOMAINS?.trim() ? 'allowlist' : 'invite';
}

/** WHC_PASSKEYS: `required` (the default, also when unset) or `optional`. */
function passkeysMode(env: NodeJS.ProcessEnv): PasskeysMode {
	const v = (env.WHC_PASSKEYS ?? '').trim().toLowerCase();
	if (!v || v === 'required') return 'required';
	if (v === 'optional') return 'optional';
	throw new Error(`WHC_PASSKEYS must be 'required', 'optional' or unset, not '${v}'`);
}

function hostedConfig(env: NodeJS.ProcessEnv, mode: Config['deploymentMode']): HostedConfig {
	const account = env.WHC_HOSTED_ACCOUNT;
	const configuredRole = env.WHC_HOSTED_ROLE_ARN;
	const imageId = env.WHC_HOSTED_IMAGE;
	if ((!configuredRole && !account) || !imageId) {
		throw new Error('WHC_PROVISIONER=aws needs WHC_HOSTED_ROLE_ARN (or WHC_HOSTED_ACCOUNT) and WHC_HOSTED_IMAGE');
	}
	if (account && !/^\d{12}$/.test(account)) throw new Error('WHC_HOSTED_ACCOUNT must be a 12-digit AWS account id');
	const roleArn = configuredRole || `arn:aws:iam::${account}:role/wheelhouse-provisioner`;
	const roleAccount = /^arn:aws:iam::(\d{12}):role\/(?:[\w+=,.@-]+\/)*[\w+=,.@-]+$/.exec(roleArn)?.[1];
	if (!roleAccount || (account && account !== roleAccount)) throw new Error('WHC_HOSTED_ROLE_ARN must name an IAM role in the configured AWS account');
	const subnetId = env.WHC_HOSTED_SUBNET;
	const securityGroupId = env.WHC_HOSTED_SECURITY_GROUP;
	const region = env.WHC_HOSTED_REGION || DEFAULT_REGION;
	if (!/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region)) throw new Error('WHC_HOSTED_REGION must be an AWS region name');
	const identityCert = env.WHC_HOSTED_IDENTITY_CERT_FILE;
	let identityKey: KeyObject | undefined;
	if (identityCert) {
		try {
			identityKey = awsInstanceIdentityKey(readFileSync(identityCert));
		} catch {
			throw new Error('WHC_HOSTED_IDENTITY_CERT_FILE must be a readable RSA certificate for the configured AWS region');
		}
	}
	if ((subnetId || securityGroupId) && (!subnetId || !securityGroupId)) {
		throw new Error('WHC_HOSTED_SUBNET and WHC_HOSTED_SECURITY_GROUP must be set together');
	}
	if ((!subnetId || !securityGroupId) && mode === 'self-hosted' && env.NODE_ENV === 'production') {
		throw new Error('Self-hosted AWS provisioning requires WHC_HOSTED_SUBNET and WHC_HOSTED_SECURITY_GROUP');
	}
	return {
		roleArn,
		profile: env.WHC_HOSTED_PROFILE || undefined,
		region,
		imageId,
		sshKeyName: env.WHC_HOSTED_SSH_KEY || undefined,
		...(identityKey ? { identityKey } : {}),
		...(subnetId && securityGroupId ? { network: { subnetId, securityGroupId } } : {})
	};
}

function provisionerKind(v: string | undefined): Config['provisioner'] {
	if (!v) return undefined;
	if (v === 'local' || v === 'aws') return v;
	throw new Error(`WHC_PROVISIONER must be 'local', 'aws' or unset, not '${v}'`);
}

export function controlOrigin(c: Config): string {
	return `${c.scheme}://${c.controlHost}${c.portSuffix}`;
}

/** Where events come in (docs/events.md), on a gateway with a capture host. */
export function hooksOrigin(c: Config): string | undefined {
	return c.hooks && `${c.scheme}://${c.hooks.host}${c.portSuffix}`;
}

export function relayHost(c: Config, label: string, port?: number): string {
	return `${label}${port ? `-p${port}` : ''}.${c.relayDomain}`;
}

export function relayOrigin(c: Config, label: string, port?: number): string {
	return `${c.scheme}://${relayHost(c, label, port)}${c.portSuffix}`;
}

/** Every relay host, as a CSP source. */
export function relayWildcard(c: Config): string {
	return `${c.scheme}://*.${c.relayDomain}${c.portSuffix}`;
}

/**
 * A machine's app origin (protocol.md §12.1), `https://<label>.m.<GATEWAY host>`, with the port
 * browsers reach the gateway's TLS listener on when it isn't 443.
 */
export function machineOrigin(c: Config, label: string, publicPort: number): string {
	return `https://${label}.m.${c.controlHost}${publicPort === 443 ? '' : `:${publicPort}`}`;
}

export function previewOriginTemplate(c: Config, label: string): string {
	return `${c.scheme}://${label}-p{port}.${c.relayDomain}${c.portSuffix}`;
}

export type HostKind =
	| { kind: 'control' }
	| { kind: 'hooks' }
	| { kind: 'relay'; label: string; port: number }
	| { kind: 'unknown' };

const LABEL = /^[a-z2-7]{20}$/;

/** Classify a request's Host header. */
export function classifyHost(c: Config, hostHeader: string | undefined): HostKind {
	if (!hostHeader) return { kind: 'unknown' };
	const host = hostHeader.toLowerCase().replace(/:\d+$/, '');
	if (c.hooks && host === c.hooks.host) return { kind: 'hooks' };
	if (host === c.controlHost || c.devHosts?.includes(host)) return { kind: 'control' };
	const suffix = `.${c.relayDomain}`;
	if (!host.endsWith(suffix)) return { kind: 'unknown' };
	const sub = host.slice(0, -suffix.length);
	const m = /^([a-z2-7]+)(?:-p(\d{1,5}))?$/.exec(sub);
	if (!m || !LABEL.test(m[1]!)) return { kind: 'unknown' };
	const port = m[2] ? Number(m[2]) : 0;
	if (m[2] && (port < 1 || port > 65535 || String(port) !== m[2])) return { kind: 'unknown' };
	return { kind: 'relay', label: m[1]!, port };
}
