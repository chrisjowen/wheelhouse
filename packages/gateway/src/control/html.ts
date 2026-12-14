// Server-rendered pages for the control plane. No framework; strict CSP with only our own script.
import { BRAND } from '../brand.js';

export const esc = (s: unknown) =>
	String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Tagged template that escapes interpolations unless they are already-safe Html. */
export class Html {
	constructor(readonly value: string) {}
	toString() {
		return this.value;
	}
}
export const raw = (s: string) => new Html(s);
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
	let out = strings[0]!;
	values.forEach((v, i) => {
		out += render(v) + strings[i + 1]!;
	});
	return new Html(out);
}
function render(v: unknown): string {
	if (v instanceof Html) return v.value;
	if (Array.isArray(v)) return v.map(render).join('');
	if (v === undefined || v === null || v === false) return '';
	return esc(v);
}

export interface PageUser {
	name: string;
	isAdmin: boolean;
	/** Whether this gateway takes events, so the menu offers Events. */
	events?: boolean;
	/** The menu's sections held back as coming soon for them (WHC_COMING_SOON): marked so, even Events on a gateway without them. */
	soon?: ReadonlySet<string>;
	/** The fleets they are in, for the switcher (docs/design.md, "Fleets"); none yet shows how to get one. */
	fleets?: SwitcherFleet[];
	/** The fleet the page is about, by address; otherwise the switcher shows their first. */
	fleet?: string;
	/** Fleetyard v1's console (config.console): its menu, and whether they are on the Gateway. */
	v1?: V1Menu;
}

/** What Fleetyard v1's menu under their name shows someone (docs/design.md, "Fleetyard v1"). */
export interface V1Menu {
	/** Fleets is switched on for them (src/control/features.ts). */
	fleets: boolean;
	/** A computer of theirs is connected to the Gateway: the green light by their name. */
	connected: boolean;
	/** Their GitHub login and email, under their name. */
	login?: string | null;
	email?: string | null;
	/** Their computer on the Gateway: the one online now, else the one seen last. */
	computer?: { name: string; online: boolean };
}

/** One step of the header's trail, Fleetyard / Fleets / a fleet: a link but for the page itself. */
export interface Crumb {
	label: string;
	href?: string;
}

/** A fleet in the switcher. */
export interface SwitcherFleet {
	slug: string;
	name: string;
	kind: 'personal' | 'company';
	role: 'owner' | 'admin' | 'billing' | 'member';
}

const SWITCHER_ROLE = { owner: 'Owner', admin: 'Admin', billing: 'Billing', member: 'Member' } as const;

/** static/app.css's header (--header) and light page (--background) colours, for the browser's own bars. */
const HEADER = { light: '#fbfaf6', dark: '#0a1016' };
const PAGE = '#f6f4ee';

/** Installed from the control plane, the app opens on My machines (design.md, "Installed app"). */
export const manifest = (brandName: string) => ({
	id: '/',
	name: brandName,
	short_name: brandName,
	description: `Your Firstmates' machines, and the ${BRAND.app} on each.`,
	start_url: '/machines',
	scope: '/',
	display: 'standalone',
	theme_color: HEADER.light,
	background_color: PAGE,
	icons: [
		{ src: '/static/icon-192.png', sizes: '192x192', type: 'image/png' },
		{ src: '/static/icon-512.png', sizes: '512x512', type: 'image/png' },
		{ src: '/static/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
		{ src: '/static/app-icon.svg', sizes: 'any', type: 'image/svg+xml' }
	]
});

/** The <head> every control-plane page shares: the app's manifest, icons, theme and scripts. */
function head(title: string, brandName: string, v1 = false): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} · ${esc(brandName)}</title>
<link rel="stylesheet" href="/static/app.css">
<link rel="stylesheet" href="/static/fleet-comms.css">${v1 ? '\n<link rel="stylesheet" href="/static/fleetyard-v1.css">' : ''}
<link rel="icon" href="/static/app-icon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<meta name="theme-color" content="${HEADER.light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${HEADER.dark}" media="(prefers-color-scheme: dark)">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="${esc(brandName)}">
<script src="/static/app.js" defer></script>
<script src="/static/pwa.js" defer></script>
</head>`;
}

/** Lucide icons (as Wheelhouse uses them), drawn inline. */
const ICONS: Record<string, string> = {
	machines: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
	mates: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
	add: '<path d="M5 12h14"/><path d="M12 5v14"/>',
	billing: '<rect width="20" height="14" x="2" y="5" rx="2"/><path d="M2 10h20"/>',
	activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
	admin: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
	account: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
	cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
	events: '<path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2"/><path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06"/><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"/>',
	teams: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
	fleet: '<path d="M12 10.189V14"/><path d="M12 2v3"/><path d="M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6"/><path d="M19.38 20A11.6 11.6 0 0 0 21 14l-8.188-3.639a2 2 0 0 0-1.624 0L3 14a11.6 11.6 0 0 0 2.81 7.76"/><path d="M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/>',
	updown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
	pr: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" x2="6" y1="9" y2="21"/>',
	merge: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
	book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
	join: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>',
	leave: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="22" x2="16" y1="11" y2="11"/>',
	eyeoff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
	question: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
	chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
	anchor: '<path d="M12 22V8"/><path d="M5 12H2a10 10 0 0 0 20 0h-3"/><circle cx="12" cy="5" r="3"/>',
	back: '<path d="m15 18-6-6 6-6"/>',
	list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
	check: '<path d="M20 6 9 17l-5-5"/>',
	moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
	send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
	link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
	down: '<path d="m6 9 6 6 6-6"/>',
	overview: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
	settings:
		'<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
	logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
	play: '<polygon points="6 3 20 12 6 21 6 3"/>',
	step: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="m12 16 4-4-4-4"/>',
	closed: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
	image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
	doc: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
	preview: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>',
	github:
		'<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 3.5c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 10c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/>'
};

export function icon(name: keyof typeof ICONS, size = 18): Html {
	return raw(
		`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`
	);
}

/**
 * The left-hand menu's sections, in order, where fleets are held back as coming soon
 * (WHC_COMING_SOON=teams): the console as it was, with Fleet marked Soon.
 */
const SECTIONS: { key: string; href: string | ((fleet?: string) => string); label: string; icon: keyof typeof ICONS; admin?: boolean; soon?: string }[] = [
	{ key: 'fleet', href: (f) => (f ? `/fleets/${f}` : '/fleets'), label: 'Team', icon: 'fleet', soon: 'teams' },
	{ key: 'people', href: (f) => (f ? `/fleets/${f}/people` : '/fleets'), label: 'People & invites', icon: 'mates', soon: 'teams' },
	{ key: 'permissions', href: (f) => (f ? `/fleets/${f}/permissions` : '/fleets'), label: 'Permissions', icon: 'admin', soon: 'teams' },
	{ key: 'teams', href: '/teams', label: 'Teams', icon: 'teams' },
	{ key: 'billing', href: '/billing', label: 'Plan & billing', icon: 'billing' },
	{ key: 'activity', href: '/activity', label: 'Audit log', icon: 'activity' },
	{ key: 'admin', href: '/admin', label: 'Admin', icon: 'admin', admin: true }
];

/**
 * The settings area (docs/design.md, "Fleetyard opens on your fleet"): the fleet's people and
 * permissions, then your own account, machines and plan. Everything else is the fleet's comms.
 */
const SETTINGS: { key: string; href: (fleet?: SwitcherFleet) => string | undefined; label: string; icon: keyof typeof ICONS; group: 'fleet' | 'you'; admin?: boolean }[] = [
	{ key: 'people', href: (f) => (f?.kind === 'company' ? `/fleets/${f.slug}/people` : undefined), label: 'People & invites', icon: 'mates', group: 'fleet' },
	{ key: 'permissions', href: (f) => f && `/fleets/${f.slug}/permissions`, label: 'Permissions', icon: 'admin', group: 'fleet' },
	{ key: 'account', href: () => '/account', label: 'Account', icon: 'account', group: 'you' },
	{ key: 'machines', href: () => '/machines', label: 'Your machines', icon: 'machines', group: 'you' },
	{ key: 'billing', href: () => '/billing', label: 'Plan & billing', icon: 'billing', group: 'you' },
	{ key: 'admin', href: () => '/admin', label: 'Admin', icon: 'admin', group: 'you', admin: true }
];
/** Pages of what moved, or stayed under You, and the section they light. */
const ACTIVE: Record<string, string> = { pair: 'machines', add: 'machines', mates: 'machines', events: 'permissions' };
/** With fleets, the audit log is reached from Account, so it lights Account. */
const FLEET_ACTIVE: Record<string, string> = { ...ACTIVE, activity: 'account' };

export function layout(opts: { title: string; brandName: string; user?: PageUser; active?: string; body: Html; narrow?: boolean; side?: Html; crumbs?: Crumb[] }): string {
	const user = opts.user;
	if (user?.v1) return v1Layout(opts, user, user.v1);
	if (user?.fleets) return fleetLayout(opts, user, user.fleets);
	const active = opts.active && ACTIVE[opts.active] ? ACTIVE[opts.active] : opts.active;
	const current = (key: string) => (active === key ? raw(' aria-current="page"') : '');
	const menu = user
		? html`<nav class="sidebar" aria-label="Menu">
				<p class="mono-label">Fleet</p>
				${SECTIONS.filter((s) => !s.admin || user.isAdmin).map(
					(s) =>
						html`<a class="nav-item" href="${typeof s.href === 'string' ? s.href : s.href()}" data-nav="${s.key}"${current(s.key)}>${icon(s.icon)}${s.label}${user.soon?.has(s.soon ?? s.key) ? html`<span class="nav-soon" data-nav-soon>Soon</span>` : ''}</a>`
				)}
				<p class="mono-label">You</p>
				<a class="nav-item" href="/machines" data-nav="machines"${current('machines')}>${icon('machines')}Your paired machines</a>
				<a class="nav-item" href="/moved" data-nav="wheelhouse"${current('wheelhouse')}>${icon('link')}In Wheelhouse now</a>
				<div class="nav-foot"><a class="nav-item" href="/account"${current('account')}>${icon('account')}${user.name}</a></div>
			</nav>`
		: '';
	return frame(opts, user, menu, `shell${user ? '' : ' bare'}`, opts.body, opts.narrow ? 'narrow' : '');
}

/**
 * Signed in with fleets open to them: the header holds the fleet picker, the fleet's comms and a small
 * settings area, and nothing else (docs/design.md, "Fleetyard opens on your fleet"). A settings page
 * has the settings' own short menu beside it.
 */
function fleetLayout(opts: { title: string; brandName: string; active?: string; body: Html; narrow?: boolean }, user: PageUser, fleets: SwitcherFleet[]): string {
	const active = opts.active && FLEET_ACTIVE[opts.active] ? FLEET_ACTIVE[opts.active] : opts.active;
	const here = fleets.find((f) => f.slug === user.fleet) ?? fleets[0];
	const settings = SETTINGS.filter((s) => (!s.admin || user.isAdmin) && s.href(here));
	const inSettings = settings.some((s) => s.key === active);
	const current = (on: boolean) => (on ? raw(' aria-current="page"') : '');
	const soon = (key: string) => (user.soon?.has(key) ? html`<span class="nav-soon" data-nav-soon>Soon</span>` : '');
	const nav = html`${switcher(fleets, here?.slug)}
		<nav class="top-nav" aria-label="Menu">
			<a href="${here ? `/fleets/${here.slug}` : '/fleets'}" data-nav="fleet"${current(active === 'fleet')}>Comms</a>
			<a href="${settings[0]!.href(here)}" data-nav="settings"${current(inSettings)}>Settings</a>
		</nav>`;
	const group = (g: 'fleet' | 'you', label: string) => {
		const items = settings.filter((s) => s.group === g);
		return items.length
			? html`<p class="mono-label">${label}</p>${items.map((s) => html`<a class="nav-item" href="${s.href(here)}" data-nav="${s.key}"${current(active === s.key)}>${icon(s.icon, 16)}${s.label}${soon(s.key)}</a>`)}`
			: '';
	};
	const body = inSettings
		? html`<div class="settings-area"><nav class="settings-nav" aria-label="Settings">${group('fleet', here?.name ?? 'Fleet')}${group('you', 'You')}</nav><div class="settings-body">${opts.body}</div></div>`
		: opts.body;
	return frame(opts, user, '', 'shell fleet-mode', body, `${opts.narrow && !inSettings ? 'narrow' : ''}${inSettings ? ' wide' : ''}`, nav);
}

/**
 * Fleetyard v1 (docs/design.md, "Fleetyard v1"): no menu across the top. The header has where you are
 * (Fleetyard / Fleets / a fleet) and your name, which opens the menu under it: your account and
 * connection, Admin for the gateway's admins, and signing out. A green light by your name says a
 * computer of yours is on the Gateway. A fleet's pages have its own menu down the left (`side`).
 */
function v1Layout(opts: { title: string; brandName: string; body: Html; narrow?: boolean; side?: Html; crumbs?: Crumb[] }, user: PageUser, menu: V1Menu): string {
	const crumbs = opts.crumbs ?? [{ label: opts.title }];
	const trail = html`<nav class="v2-crumb" aria-label="Where you are">${crumbs.map((c) => html`<span class="sep">/</span>${c.href ? html`<a href="${c.href}">${c.label}</a>` : html`<span>${c.label}</span>`}`)}</nav>`;
	const main = opts.side ? 'v2-main' : opts.narrow ? 'narrow' : '';
	return frame(opts, undefined, opts.side ?? '', `shell fleet-mode v1${opts.side ? ' v2-with-side' : ''}`, opts.body, main, html`${trail}${userMenu(user, menu)}`, true, menu.fleets ? '/fleets' : '/account');
}

/** Your name, top right, and the menu under it. */
function userMenu(user: PageUser, menu: V1Menu): Html {
	const handle = [menu.login && `@${menu.login}`, menu.email].filter(Boolean).join(' · ');
	const computer = menu.computer
		? `${menu.computer.name} is ${menu.computer.online ? 'online on the Gateway' : 'connected · offline'}`
		: 'No computer connected yet';
	return html`<details class="v2-me" data-user-menu>
		<summary class="v2-chip"><span class="avatar">${initials(user.name)}${menu.connected ? html`<span class="v1-dot on" title="Connected to the Gateway" data-who-connected></span>` : ''}</span><span class="nm">${user.name}</span>${icon('down', 15)}</summary>
		<div class="v2-pop">
			<div class="v2-pop-head"><span class="avatar">${initials(user.name)}</span><div><strong>${user.name}</strong>${handle ? html`<div class="small muted">${handle}</div>` : ''}</div></div>
			<div class="v2-pop-conn" data-menu-computer><span class="v1-dot sm${menu.computer?.online ? ' on' : ''}"></span>${computer}</div>
			${menu.fleets ? html`<a href="/fleets" data-nav="fleets">${icon('fleet', 16)}Fleets</a>` : ''}
			<a href="/account" data-nav="account">${icon('account', 16)}Account &amp; connection</a>
			${user.isAdmin ? html`<a href="/admin" data-nav="admin">${icon('admin', 16)}Admin</a>` : ''}
			<hr><form method="post" action="/signout"><button class="v2-signout">${icon('logout', 16)}Sign out</button></form>
		</div>
	</details>`;
}

/** The page around a menu: the header, the menu if any, and the page itself. */
function frame(opts: { title: string; brandName: string }, user: PageUser | undefined, menu: Html | string, shell: string, body: Html, main: string, nav?: Html, v1 = false, home = '/'): string {
	return `${head(opts.title, opts.brandName, v1)}
<body>
<div class="${shell}">
<header class="top"><a class="brand" href="${esc(home)}"><span class="logo-mark">${icon('link', 20).value}</span><span class="brand-name">${esc(opts.brandName)}</span></a>${nav ? render(nav) : ''}${user ? render(html`<a class="who" href="/account"><span class="avatar">${initials(user.name)}</span><span>${user.name}</span></a>`) : ''}</header>
${render(menu)}
<main class="${main.trim()}">
${body.value}
<footer class="source-foot"><a href="/source">Source code</a> · FSL-1.1-MIT</footer>
</main>
</div>
</body>
</html>`;
}

/**
 * The fleet picker in the header, as Docket Cloud's account switcher: the fleet the page is about, and
 * every fleet they are in, then making one or joining one. The only way between fleets.
 */
function switcher(fleets: SwitcherFleet[], current?: string): Html {
	const here = fleets.find((f) => f.slug === current) ?? fleets[0];
	const says = (f: SwitcherFleet) => (f.kind === 'personal' ? 'Personal' : `Organisation · ${SWITCHER_ROLE[f.role]}`);
	const mark = (f: SwitcherFleet, i: number) => html`<span class="avatar sq" data-hue="${i % 6}">${initials(f.name)}</span>`;
	return html`<details class="fleet-switch" data-fleet-switch>
		<summary>${here ? html`${mark(here, fleets.indexOf(here))}<span class="fs-name"><strong>${here.name}</strong><span>${says(here)}</span></span>` : html`<span class="avatar sq">${icon('fleet', 16)}</span><span class="fs-name"><strong>No fleet yet</strong><span>Create or join one</span></span>`}${icon('updown', 16)}<span class="sr-only">Switch fleet</span></summary>
		<div class="fs-menu">
			${fleets.length ? html`<p class="mono-label">Your fleets</p>` : ''}
			${fleets.map(
				(f, i) =>
					html`<a href="/fleets/${f.slug}"${f === here ? raw(' aria-current="true"') : ''} data-switch-to="${f.slug}">${mark(f, i)}<span class="fs-name"><strong>${f.name}</strong><span>/${f.slug}</span></span><span class="role-chip">${f.kind === 'personal' ? 'Personal' : SWITCHER_ROLE[f.role]}</span></a>`
			)}
			<a href="/fleets/new" data-switch-new>${icon('add', 16)} New fleet</a>
			<a href="/join" data-switch-join>${icon('link', 16)} Join with an invite</a>
		</div>
	</details>`;
}

/** Up to two letters for an avatar. */
export function initials(name: string): string {
	const words = name.replace(/[\u2019']s\b/g, '').split(/[\s._-]+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
	return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? words[0]?.[1] ?? '')).toUpperCase() || '?';
}

/**
 * What the relayed Wheelhouse may use from inside the installed app's frame (design.md,
 * "Installed app"). The page's Permissions-Policy allows the microphone for itself and the frame's
 * origin only, since a page can delegate only what it has.
 */
export const APP_FRAME_ALLOW = 'clipboard-read; clipboard-write; fullscreen; microphone; web-share';

/**
 * A machine inside the installed app: the relay host fills the screen in a frame, so the app never
 * leaves its own origin (and Android never shows its browser bar). pwa.js points the frame at the
 * entry ticket in the URL's fragment, or at the relay host's root when there is none; or at `src`,
 * a machine's own origin (protocol.md §12.6), which with `signIn` may ask for a passkey there.
 */
export function appFramePage(opts: { title: string; origin: string; brandName: string; src?: string; signIn?: boolean }): string {
	return `${head(opts.title, opts.brandName)}
<body class="app-frame">
<iframe data-app-frame data-origin="${esc(opts.origin)}"${opts.src ? ` data-src="${esc(opts.src)}"` : ''} title="${esc(opts.title)}" allow="${APP_FRAME_ALLOW}${opts.signIn ? '; publickey-credentials-get' : ''}"></iframe>
</body>
</html>`;
}

/** What the installed app shows when the gateway can't be reached. The service worker keeps a copy. */
export function offlinePage(brandName: string): string {
	return layout({
		title: 'Offline',
		brandName,
		narrow: true,
		body: html`<section class="card">
			<h1>You're offline</h1>
			<p>${brandName} can't be reached right now. Check your connection, then try again.</p>
			<p><a class="button" href="/machines">Try again</a></p>
		</section>`
	});
}

export function ago(ms: number | null | undefined, now = Date.now()): string {
	if (!ms) return 'never';
	const s = Math.max(0, Math.round((now - ms) / 1000));
	if (s < 45) return 'just now';
	const m = Math.round(s / 60);
	if (m < 60) return `${m} min ago`;
	const h = Math.round(m / 60);
	if (h < 36) return `${h} h ago`;
	return `${Math.round(h / 24)} days ago`;
}

export function when(ms: number | null | undefined): string {
	if (!ms) return '';
	return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}
