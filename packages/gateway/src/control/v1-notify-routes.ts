// The routes of a fleet's notification settings on Fleetyard v1 (src/control/v1-notify.ts), under
// /fleets/<slug>/settings: Event sources, Notification rules and the Routing preview. Every member of
// the fleet sees them; only its managers (owners and admins) add, change or test anything, as for a
// fleet's sources on its Events pages (docs/events.md, "Who may add sources").
import type { Entitlements } from '../entitlements/service.js';
import type { Capture } from '../events/capture.js';
import { GITHUB_KINDS, githubSample, isGithubKind, normaliseGithub, type SampleCast } from '../events/github.js';
import { isKindPattern, SOURCE_CEILINGS, type EventSource, type EventStore } from '../events/sources.js';
import { isNotifyKind, type NormalEvent } from '../notify/model.js';
import type { Notifications } from '../notify/notifications.js';
import { checkFilter, FILTER_KEYS, githubStarters, SHIP_RULE_KINDS, type Route, type Rule, type RuleInput } from '../notify/rules.js';
import type { Organization, OrgRole, Store } from '../store.js';
import { looksSecret } from '../teams/facts.js';
import type { Fleets } from '../teams/fleets.js';
import type { Html } from './html.js';
import { Flashes, OnceForms } from './once.js';
import { isManager } from './v1.js';
import {
	addSourcePage,
	deliveryPage,
	newSourcePage,
	previewPage,
	routeChoice,
	ruleFormPage,
	rulesPage,
	sampleKinds,
	samplePage,
	settingsPath,
	sourcePage,
	sourcesPage,
	type RuleForm,
	type RuleSource,
	type Sample,
	type Starter
} from './v1-notify.js';

type Fleet = Organization & { role: OrgRole };

/** The capture host's sources and their origin, on a gateway that takes events. */
export interface NotifyEvents {
	store: EventStore;
	capture: Capture;
	origin: string;
}

/** What the routes need from Fleetyard v1's routes: a fleet page with its menu, a redirect, a message. */
export interface NotifyKit<C> {
	page(c: C, fleet: Fleet, title: string, body: Html, status?: number): Promise<void>;
	redirect(c: C, location: string): void;
	message(c: C, status: number, title: string, text: string): void;
}

interface Ctx {
	auth?: { user: { id: string; name: string; github_login: string | null }; session: { id: string } };
	url: URL;
	ip: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RULE_ID = /^sr_[a-z2-7]{8}$/;
const SAMPLE_OUTSIDER = 'kwame-contract';

export class NotifyRoutes<C extends Ctx> {
	private forms = new OnceForms<string>();
	private secrets = new Flashes<{ secret: string; rotated: boolean }>();
	private saved = new Flashes<string>();

	constructor(
		private notify: Notifications,
		private events: NotifyEvents | undefined,
		private store: Store,
		private fleets: Fleets,
		private entitlements: Entitlements,
		private kit: NotifyKit<C>
	) {}

	/** Handles a request under a fleet's /settings (`rest` is what follows it); false when it isn't one of these. */
	async handle(c: C, fleet: Fleet, method: string, rest: string, body: Record<string, unknown>): Promise<boolean> {
		const done = async (work: unknown) => {
			await work;
			return true;
		};
		const manage = isManager(fleet.role);
		const managersOnly = () => done(this.kit.message(c, 403, 'Managers only', 'Only the fleet’s managers change its notification settings.'));
		if (rest === '/sources' && method === 'GET') return done(this.sources(c, fleet));
		if (rest === '/sources' && method === 'POST') return manage ? done(this.create(c, fleet, body)) : managersOnly();
		if (rest === '/sources/new' && method === 'GET') return manage ? done(this.kit.page(c, fleet, 'Add a source', addSourcePage(fleet))) : managersOnly();
		const np = /^\/sources\/new\/(github|custom)$/.exec(rest);
		if (np && method === 'GET') return manage ? done(this.newSource(c, fleet, np[1] as 'github' | 'custom')) : managersOnly();
		const s = /^\/sources\/([0-9a-f-]{36})(?:\/(sample|rotate|pause|resume|delete)|\/deliveries\/(\d{1,15}))?$/.exec(rest);
		if (s) {
			const source = UUID.test(s[1]!) && (await this.on(c, fleet)) ? await this.events!.store.get(fleet.id, s[1]!) : undefined;
			if (!source) return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
			if (s[3] && method === 'GET') return done(this.delivery(c, fleet, source, Number(s[3])));
			if (!s[2] && method === 'GET') return done(this.source(c, fleet, source));
			if (!s[2] || method !== 'POST') return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
			if (!manage) return managersOnly();
			return done(this.sourceAction(c, fleet, source, s[2] as 'sample' | 'rotate' | 'pause' | 'resume' | 'delete', body));
		}
		if (rest === '/rules' && method === 'GET') return done(this.rules(c, fleet));
		if (rest === '/rules' && method === 'POST') return manage ? done(this.saveRule(c, fleet, undefined, body)) : managersOnly();
		if (rest === '/rules/new' && method === 'GET') return manage ? done(this.ruleForm(c, fleet, c.url.searchParams.get('source') ?? 'ships')) : managersOnly();
		const r = /^\/rules\/(sr_[a-z2-7]{8})(?:\/(toggle|delete))?$/.exec(rest);
		if (r) {
			const rule = RULE_ID.test(r[1]!) ? await this.notify.rules.get(fleet.id, r[1]!) : undefined;
			if (!rule) return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
			if (method === 'GET' && !r[2]) return manage ? done(this.ruleForm(c, fleet, rule.source_id ?? 'ships', rule)) : done(this.kit.redirect(c, settingsPath(fleet.slug, 'rules')));
			if (method !== 'POST') return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
			if (!manage) return managersOnly();
			if (r[2] === 'toggle') return done(this.toggle(c, fleet, rule));
			if (r[2] === 'delete') return done(this.deleteRule(c, fleet, rule));
			return done(this.saveRule(c, fleet, rule, body));
		}
		if (rest === '/preview' && method === 'GET') return done(this.preview(c, fleet));
		return false;
	}

	private audit(c: C, kind: string, fleet: Fleet, detail: Record<string, unknown> = {}) {
		return this.store.audit(kind, { userId: c.auth!.user.id, ip: c.ip, detail: { org: fleet.id, ...detail } });
	}

	/** Whether this gateway takes events and the fleet has them on, or why not. */
	private async eventsOff(c: C, fleet: Fleet): Promise<string | undefined> {
		if (!this.events) return 'This gateway takes no events: it has no capture host.';
		const ents = await this.entitlements.of(fleet.id, { userId: c.auth!.user.id });
		if (ents.events.on) return undefined;
		const reason: Record<string, string> = {
			suspended: 'This fleet is suspended.',
			not_in_plan: 'Events aren’t in this fleet’s plan yet.',
			invite_only: 'Events are by invite on this fleet’s plan.',
			off_by_org: 'A manager switched events off for this fleet.',
			needs_role: 'Events need another role in this fleet.'
		};
		return reason[ents.events.reason ?? ''] ?? 'Events are off for this fleet.';
	}

	private async on(c: C, fleet: Fleet): Promise<boolean> {
		return !(await this.eventsOff(c, fleet));
	}

	private flash(c: C, said: string) {
		return this.saved.put(c.auth!.session.id, said);
	}

	private savedNow(c: C) {
		return this.saved.take(c.url.searchParams.get('saved'), c.auth!.session.id);
	}

	// ---- sources ----

	private async sources(c: C, fleet: Fleet) {
		const off = await this.eventsOff(c, fleet);
		if (off) return this.kit.page(c, fleet, 'Event sources', sourcesPage({ fleet, off: { why: off } }));
		const { store, origin } = this.events!;
		const ents = await this.entitlements.of(fleet.id, { userId: c.auth!.user.id });
		const list = await store.list(fleet.id);
		const view = {
			fleet,
			address: `${origin}/f/${await store.hookId(fleet.id)}`,
			sources: list,
			most: ents.events.limits.sources,
			retentionDays: ents.events.limits.retention_days
		};
		this.kit.page(c, fleet, 'Event sources', sourcesPage({ fleet, view, saved: this.savedNow(c) }));
	}

	private starters(fleet: Fleet, preset: 'github' | 'custom'): Starter[] {
		if (preset !== 'github') return [];
		return githubStarters(null).map((s, i) => ({ key: String(i), ticked: s.ticked, name: s.name, on: s.on, as: s.as, to: s.to, filter: Object.keys(s.filter).length ? `where ${Object.entries(s.filter).map(([k, v]) => `${k} is ${String(v)}`).join(', ')}` : '' }));
	}

	private async newSource(c: C, fleet: Fleet, preset: 'github' | 'custom', o: { error?: string; values?: { name?: string; kinds?: string[] }; status?: number } = {}) {
		const off = await this.eventsOff(c, fleet);
		if (off) return this.kit.page(c, fleet, 'Event sources', sourcesPage({ fleet, off: { why: off } }), 403);
		const once = this.forms.issue(c.auth!.session.id);
		this.kit.page(c, fleet, 'Add a source', newSourcePage({ fleet, preset, once, starters: this.starters(fleet, preset), error: o.error, values: o.values }), o.status);
	}

	private async create(c: C, fleet: Fleet, body: Record<string, unknown>) {
		const off = await this.eventsOff(c, fleet);
		if (off) return this.kit.page(c, fleet, 'Event sources', sourcesPage({ fleet, off: { why: off } }), 403);
		const preset = body.preset === 'github' ? 'github' : body.preset === 'custom' ? 'custom' : undefined;
		if (!preset) return this.kit.message(c, 400, 'Not made', 'Pick GitHub or Custom (signed).');
		const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
		const kinds =
			preset === 'github'
				? GITHUB_KINDS.filter((k) => body[`kind:${k.kind}`] === '1').map((k) => k.kind as string)
				: String(body.kinds ?? '')
						.split(/[\s,]+/)
						.filter(Boolean)
						.map((k) => (k === '*' || k.startsWith('custom.') ? k : `custom.${k}`));
		const again = (error: string, status = 400) => this.newSource(c, fleet, preset, { error, values: { name, kinds }, status });
		if (!name) return again('Give the source a name.');
		if (looksSecret(name)) return again('That name looks like a secret.');
		if (!kinds.length) return again('Tick at least one kind of event it accepts.');
		const bad = kinds.find((k) => !isKindPattern(k));
		if (bad) return again(`“${bad}” isn’t a kind: lower-case words with dots, such as deploy.finished or deploy.*.`);
		const { store } = this.events!;
		const made = this.forms.run(body.once, c.auth!.session.id, async () => {
			const most = (await this.entitlements.of(fleet.id, { userId: c.auth!.user.id })).events.limits.sources;
			if (most !== null && (await store.count(fleet.id)) >= most) return 'full';
			const { source, secret } = await store.create(fleet.id, { preset, name, accept: { kinds: [...new Set(kinds)].slice(0, 50) }, limits: { ...SOURCE_CEILINGS }, createdBy: c.auth!.user.id });
			await this.audit(c, 'events.source.created', fleet, { source: source.id, preset, name, via: 'v1' });
			// The starter rules ticked, for the kinds it accepts.
			const starters = preset === 'github' ? githubStarters(null) : [];
			for (const [i, s] of starters.entries()) {
				if (body[`starter:${i}`] !== '1' || !kinds.includes(s.on)) continue;
				const { ticked: _ticked, ...rule } = s;
				const made = await this.notify.rules.create(fleet.id, { ...rule, source_id: source.id, enabled: true }, c.auth!.user.id);
				await this.audit(c, 'fleet.notify_rule.created', fleet, { rule: made.id, source: source.id, on: made.on, as: made.as, starter: true });
			}
			return `${settingsPath(fleet.slug, 'sources')}/${source.id}?shown=${this.secrets.put(c.auth!.session.id, { secret, rotated: false })}`;
		});
		if (!made) return again('This form is out of date: try again.', 409);
		const result = await made;
		if (result === 'full') return again('This fleet has all the sources its plan allows.', 403);
		this.kit.redirect(c, result);
	}

	private async source(c: C, fleet: Fleet, s: EventSource, o: { error?: string; status?: number } = {}) {
		const { store, origin } = this.events!;
		const ents = await this.entitlements.of(fleet.id, { userId: c.auth!.user.id });
		const [pinged, receipts, rules, by] = await Promise.all([
			store.pinged(s.id),
			store.receipts(s.id, ents.events.limits.retention_days, 30),
			this.notify.rules.of(fleet.id, s.id),
			s.created_by ? this.store.getUser(s.created_by) : Promise.resolve(undefined)
		]);
		const body = sourcePage({
			fleet,
			source: s,
			url: `${origin}/f/${await store.hookId(fleet.id)}/${s.hook_path}`,
			shown: this.secrets.take(c.url.searchParams.get('shown'), c.auth!.session.id),
			pinged,
			receipts,
			rules: rules.length,
			retentionDays: ents.events.limits.retention_days,
			createdBy: by?.name,
			saved: this.savedNow(c),
			error: o.error
		});
		this.kit.page(c, fleet, s.name, body, o.status);
	}

	private async delivery(c: C, fleet: Fleet, s: EventSource, id: number) {
		const receipt = Number.isSafeInteger(id) ? await this.events!.store.receipt(s.id, id) : undefined;
		if (!receipt) return this.kit.message(c, 404, 'Not found', 'There is nothing here.');
		const plan = receipt.event && receipt.event.kind !== 'github.ping' ? await this.notify.plan(fleet, receipt.event, s.id) : undefined;
		this.kit.page(c, fleet, 'A delivery', deliveryPage({ fleet, source: s, receipt, plan, rulesHref: settingsPath(fleet.slug, 'rules') }));
	}

	/** Who a sample names: the fleet's repo, and its people's GitHub logins, so its routing is this fleet's. */
	private async cast(c: C, fleet: Fleet, s?: EventSource): Promise<SampleCast> {
		const people = await this.fleets.people(fleet.id);
		const me = c.auth!.user.github_login ?? people.find((p) => p.github_login)?.github_login ?? 'octocat';
		const reviewer = people.find((p) => p.github_login && p.github_login.toLowerCase() !== me.toLowerCase())?.github_login ?? 'maya-chen';
		const named = s && /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(s.name) ? s.name.toLowerCase() : undefined;
		const filtered = s ? (await this.notify.rules.of(fleet.id, s.id)).flatMap((r) => (Array.isArray(r.filter.repo) ? r.filter.repo : []))[0] : undefined;
		return { repo: named ?? filtered ?? `example/${fleet.slug}`, author: me, reviewer };
	}

	private async sourceAction(c: C, fleet: Fleet, s: EventSource, action: 'sample' | 'rotate' | 'pause' | 'resume' | 'delete', body: Record<string, unknown>) {
		const { store, capture } = this.events!;
		const back = (said: string) => this.kit.redirect(c, `${settingsPath(fleet.slug, 'sources')}/${s.id}?saved=${this.flash(c, said)}`);
		if (action === 'rotate') {
			const secret = await store.rotate(fleet.id, s.id);
			if (!secret) return this.kit.message(c, 404, 'Not found', 'There is nothing here.');
			await this.audit(c, 'events.source.rotated', fleet, { source: s.id, via: 'v1' });
			return this.kit.redirect(c, `${settingsPath(fleet.slug, 'sources')}/${s.id}?shown=${this.secrets.put(c.auth!.session.id, { secret, rotated: true })}`);
		}
		if (action === 'pause' || action === 'resume') {
			await store.setPaused(fleet.id, s.id, action === 'pause');
			await this.audit(c, action === 'pause' ? 'events.source.paused' : 'events.source.resumed', fleet, { source: s.id, via: 'v1' });
			return back(action === 'pause' ? 'Paused: deliveries are answered 202 and nothing is kept.' : 'Resumed.');
		}
		if (action === 'delete') {
			await store.remove(fleet.id, s.id);
			await this.audit(c, 'events.source.deleted', fleet, { source: s.id, name: s.name, via: 'v1' });
			return this.kit.redirect(c, `${settingsPath(fleet.slug, 'sources')}?saved=${this.flash(c, `${s.name} is deleted, with its rules.`)}`);
		}
		const kind = String(body.kind ?? '');
		if (!sampleKinds(s).some((k) => k.kind === kind)) return this.source(c, fleet, s, { error: 'Pick a sample from the list.', status: 400 });
		const done = await capture.sendSample(fleet.id, s.id, kind, await this.cast(c, fleet, s), body.tome === '1' ? c.auth!.user.id : undefined);
		if (!done) return this.source(c, fleet, s, { error: 'This source’s secret can’t be opened on this gateway. Rotate it to make a new one.', status: 409 });
		await this.audit(c, 'events.source.sampled', fleet, { source: s.id, kind, tome: body.tome === '1' });
		this.kit.page(c, fleet, 'Sample event', samplePage({ fleet, source: s, outcome: done.outcome, plan: done.plan, event: done.event, routed: done.routed, rulesHref: settingsPath(fleet.slug, 'rules') }));
	}

	// ---- rules ----

	/** The sources a fleet's rules read: its members' ships, then each of its event sources. */
	private async ruleSources(c: C, fleet: Fleet): Promise<(RuleSource & { source?: EventSource })[]> {
		const out: (RuleSource & { source?: EventSource })[] = [{ id: null, name: 'Members’ ships', preset: 'ships' }];
		if (this.events && (await this.on(c, fleet))) for (const s of await this.events.store.list(fleet.id)) out.push({ id: s.id, name: s.name, preset: s.preset, source: s });
		return out;
	}

	private async rules(c: C, fleet: Fleet, o: { error?: string; status?: number } = {}) {
		const [rules, sources, people] = await Promise.all([this.notify.rules.list(fleet.id), this.ruleSources(c, fleet), this.fleets.people(fleet.id)]);
		const body = rulesPage({ fleet, rules, sources, logins: people.map((p) => ({ name: p.name, login: p.github_login })), saved: this.savedNow(c), error: o.error });
		this.kit.page(c, fleet, 'Notification rules', body, o.status);
	}

	private formOf(r?: Rule, source?: RuleSource): RuleForm {
		const to = routeChoice(r?.to ?? (source?.preset === 'github' ? { requested_reviewers: true } : { role: 'admin' }));
		const el = routeChoice(r?.else ?? null);
		const filter: Record<string, string> = {};
		for (const [k, v] of Object.entries(r?.filter ?? {})) filter[k] = typeof v === 'boolean' ? String(v) : (v as string[]).join(', ');
		return {
			name: r?.name ?? '',
			on: r?.on ?? (source?.preset === 'ships' ? 'ship.task.waiting' : source?.preset === 'github' ? 'github.pull_request.review_requested' : ''),
			filter,
			to: to.pick,
			toWho: to.who,
			else: el.pick,
			elseWho: el.who,
			as: r?.as ?? (source?.preset === 'github' ? 'review' : 'waiting'),
			title: r?.title ?? '',
			body: r?.body ?? '',
			enabled: r?.enabled ?? true
		};
	}

	private async ruleForm(c: C, fleet: Fleet, sourceKey: string, rule?: Rule, o: { form?: RuleForm; error?: string; status?: number } = {}) {
		const source = (await this.ruleSources(c, fleet)).find((s) => (s.id ?? 'ships') === sourceKey);
		if (!source) return this.kit.message(c, 404, 'Not found', 'There is no such source in this fleet.');
		this.kit.page(c, fleet, rule ? 'Edit a rule' : 'New rule', ruleFormPage({ fleet, source, rule, form: o.form ?? this.formOf(rule, source), error: o.error }), o.status);
	}

	/** A route as the form picked it; a string saying what is wrong when it isn't one. */
	private async route(fleet: Fleet, pick: string, who: string): Promise<Route | string | null> {
		if (!pick) return null;
		if (pick === 'requested_reviewers' || pick === 'pr_author' || pick === 'actor' || pick === 'fleet') return { [pick]: true } as Route;
		if (pick === 'role:admin' || pick === 'role:owner') return { role: pick.slice(5) as 'admin' | 'owner' };
		const words = who
			.split(/[\s,]+/)
			.map((w) => w.replace(/^@/, '').trim())
			.filter(Boolean);
		if (pick === 'team') {
			const slug = words[0]?.toLowerCase();
			const teams = await this.store.db.query<{ slug: string }>('select slug from teams where org_id = $1', [fleet.id]);
			if (!slug || !teams.some((t) => t.slug === slug)) return `Name one of the fleet’s teams: ${teams.map((t) => t.slug).join(', ') || 'it has none'}.`;
			return { team: slug };
		}
		if (pick === 'people') {
			if (!words.length || words.length > 20) return 'Name one to 20 members by their GitHub login.';
			const people = await this.fleets.people(fleet.id);
			const missing = words.filter((w) => !people.some((p) => p.github_login?.toLowerCase() === w.toLowerCase()));
			if (missing.length) return `No member of this fleet has the GitHub login ${missing.map((m) => `@${m}`).join(', ')}.`;
			return { people: words.map((w) => people.find((p) => p.github_login?.toLowerCase() === w.toLowerCase())!.github_login!) };
		}
		return 'Pick who to notify.';
	}

	private async saveRule(c: C, fleet: Fleet, rule: Rule | undefined, body: Record<string, unknown>) {
		const sourceKey = String(body.source ?? 'ships');
		const sources = await this.ruleSources(c, fleet);
		const source = sources.find((s) => (s.id ?? 'ships') === sourceKey);
		if (!source) return this.kit.message(c, 404, 'Not found', 'There is no such source in this fleet.');
		const str = (k: string, max: number) => String(body[k] ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
		const filterText: Record<string, string> = {};
		for (const k of FILTER_KEYS) if (str(`f_${k}`, 400)) filterText[k] = str(`f_${k}`, 400);
		const form: RuleForm = {
			name: str('name', 80),
			on: str('on', 120),
			filter: filterText,
			to: str('to', 40),
			toWho: str('to_who', 400),
			else: str('else', 40),
			elseWho: str('else_who', 400),
			as: isNotifyKind(body.as) ? body.as : 'fyi',
			title: str('title', 200),
			body: str('body', 400),
			enabled: body.enabled === '1'
		};
		const again = (error: string) => this.ruleForm(c, fleet, sourceKey, rule, { form, error, status: 400 });
		if (!form.name) return again('Give the rule a name.');
		const kinds: readonly string[] = source.preset === 'ships' ? SHIP_RULE_KINDS.map((k) => k.kind) : source.preset === 'github' ? GITHUB_KINDS.map((k) => k.kind) : [];
		if (source.preset === 'custom' ? !(isKindPattern(form.on) && form.on.startsWith('custom.') && !form.on.includes('*')) : !kinds.includes(form.on)) return again('Pick which event it is for.');
		if (source.preset === 'github' && !isGithubKind(form.on)) return again('Pick which event it is for.');
		if (!isNotifyKind(body.as)) return again('Pick what kind of notification it sends.');
		const raw: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(filterText)) raw[k] = k === 'draft' ? (v === 'true' ? true : v === 'false' ? false : undefined) : v;
		if (filterText.draft && raw.draft === undefined) return again('Draft is true or false.');
		const to = await this.route(fleet, form.to, form.toWho);
		if (typeof to === 'string') return again(to);
		if (!to) return again('Pick who to notify.');
		const otherwise = await this.route(fleet, form.else, form.elseWho);
		if (typeof otherwise === 'string') return again(otherwise);
		if ([form.name, form.title, form.body].some((x) => x && looksSecret(x))) return again('That looks like a secret. Leave secrets out of a rule.');
		const input: RuleInput = { source_id: source.id, name: form.name, on: form.on, filter: checkFilter(raw), as: form.as, title: form.title || null, body: form.body || null, to, else: otherwise, enabled: form.enabled };
		if (rule) {
			await this.notify.rules.update(fleet.id, rule.id, input);
			await this.audit(c, 'fleet.notify_rule.changed', fleet, { rule: rule.id, on: input.on, as: input.as, enabled: input.enabled });
		} else {
			const made = await this.notify.rules.create(fleet.id, input, c.auth!.user.id);
			await this.audit(c, 'fleet.notify_rule.created', fleet, { rule: made.id, source: source.id, on: made.on, as: made.as });
		}
		this.kit.redirect(c, `${settingsPath(fleet.slug, 'rules')}?saved=${this.flash(c, rule ? 'Saved.' : `Made “${form.name}”.`)}`);
	}

	private async toggle(c: C, fleet: Fleet, rule: Rule) {
		await this.notify.rules.setEnabled(fleet.id, rule.id, !rule.enabled);
		await this.audit(c, 'fleet.notify_rule.changed', fleet, { rule: rule.id, enabled: !rule.enabled });
		this.kit.redirect(c, `${settingsPath(fleet.slug, 'rules')}?saved=${this.flash(c, `${rule.name} is ${rule.enabled ? 'off' : 'on'}.`)}`);
	}

	private async deleteRule(c: C, fleet: Fleet, rule: Rule) {
		await this.notify.rules.remove(fleet.id, rule.id);
		await this.audit(c, 'fleet.notify_rule.deleted', fleet, { rule: rule.id });
		this.kit.redirect(c, `${settingsPath(fleet.slug, 'rules')}?saved=${this.flash(c, `${rule.name} is deleted.`)}`);
	}

	// ---- the routing preview ----

	/** The samples the preview runs: GitHub's kinds with this fleet's logins, an outsider, and members' ships. */
	private async samples(c: C, fleet: Fleet): Promise<{ sample: Sample; event: NormalEvent; source: string | null }[]> {
		const github = this.events && (await this.on(c, fleet)) ? (await this.events.store.list(fleet.id)).find((s) => s.preset === 'github') : undefined;
		const cast = await this.cast(c, fleet, github);
		const src = github ? { id: github.id, name: github.name, preset: 'github' } : { id: 'sample', name: 'GitHub (sample)', preset: 'github' };
		const gh = (key: string, label: string, says: string, kind: string, over: Partial<SampleCast> = {}) => {
			const sample = githubSample(kind, { ...cast, ...over })!;
			const n = normaliseGithub(kind, sample.payload);
			return { sample: { key, label, says }, event: { id: `preview-${key}`, kind, at: this.notify.now(), source: src, ...n } as NormalEvent, source: github?.id ?? 'none' };
		};
		// A ship's samples come from someone else's ship, so the preview shows who it reaches.
		const people = await this.fleets.people(fleet.id);
		const member = people.find((p) => p.user_id !== c.auth!.user.id && p.role === 'member') ?? people.find((p) => p.user_id !== c.auth!.user.id) ?? people[0]!;
		const first = member.name.split(/\s+/)[0]!.toLowerCase();
		const task = { id: 'tp-share-links', title: 'Shareable album links', project: fleet.slug };
		const ship = (key: string, label: string, says: string, kind: string, body: Record<string, unknown>) => ({
			sample: { key, label, says },
			event: { id: `preview-${key}`, kind, at: this.notify.now(), source: null, actor: { member: member.user_id, name: member.name, login: member.github_login ?? undefined }, ship: { id: 'sample', name: `${first}-mbp` }, body: { task, ...body } } as NormalEvent,
			source: null
		});
		return [
			gh('review', 'Review requested', `@${cast.author} asks @${cast.reviewer}`, 'github.pull_request.review_requested'),
			gh('outsider', 'Review from an outsider', `@${cast.author} asks @${SAMPLE_OUTSIDER}`, 'github.pull_request.review_requested', { reviewer: SAMPLE_OUTSIDER }),
			gh('failed', 'Workflow failed', `CI failed on share-links, pushed by @${cast.author}`, 'github.workflow_run.completed'),
			gh('passed', 'Workflow passed', 'CI succeeded: a filter should drop it', 'github.workflow_run.completed', { conclusion: 'success' }),
			gh('release', 'Release published', `v2.4.0, published by @${cast.reviewer}`, 'github.release.published'),
			gh('opened', 'PR opened', `@${cast.author} opens #41`, 'github.pull_request.opened'),
			ship('blocked', 'A ship is blocked', `${member.name}’s task waits on a manager`, 'ship.task.waiting', { waiting: { why: 'Needs the staging API key from a manager.' } }),
			ship('raised', 'A ship raised a PR', `${member.name}’s Firstmate opened #41`, 'ship.pr.raised', { pr: { url: `https://github.com/${cast.repo}/pull/41`, repo: cast.repo, number: 41, title: 'feat: shareable album links' } })
		];
	}

	private async preview(c: C, fleet: Fleet) {
		const all = await this.samples(c, fleet);
		const picked = all.find((s) => s.sample.key === c.url.searchParams.get('sample')) ?? all[0]!;
		// A GitHub sample with no GitHub source in the fleet has no rules to run.
		const plan = picked.source === 'none' ? await this.notify.planWith(fleet, picked.event, []) : await this.notify.plan(fleet, picked.event, picked.source);
		const note = picked.source === 'none' ? 'This fleet has no GitHub source yet: add one under Event sources to give these samples rules.' : undefined;
		this.kit.page(c, fleet, 'Routing preview', previewPage({ fleet, samples: all.map((s) => s.sample), picked: picked.sample.key, plan, note }));
	}
}
