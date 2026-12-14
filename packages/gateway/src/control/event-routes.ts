// The Events routes (docs/events.md): /events and each fleet's Events pages. A fleet's pages answer
// only its members, and to anyone else it is not there (404). Every member sees its sources; its
// owners and admins add and change them (docs/events.md, "Who may add sources").
import type { Entitlement } from '../entitlements/resolve.js';
import type { Entitlements } from '../entitlements/service.js';
import type { Capture } from '../events/capture.js';
import { SOURCE_CEILINGS, isKindPattern, isPreset, type EventSource, type EventStore, type Outcome, type SourceLimits } from '../events/sources.js';
import type { OrgRole, Organization, Store } from '../store.js';
import {
	SOURCE_TABS,
	addSourcePage,
	canManageSources,
	customSetupPage,
	eventsOff,
	eventsPage,
	fleetsPage,
	limitsPage,
	sourceAcceptsPage,
	sourceLimitsPage,
	sourceReceiptsPage,
	sourceSetupPage,
	type FleetView,
	type SourceTab
} from './events.js';
import { html } from './html.js';
import { Flashes, OnceForms } from './once.js';
import type { PageKit, TeamCtx } from './team-routes.js';

/** What the routes need of events: the sources, the capture host, and its origin. */
export interface EventsKit {
	store: EventStore;
	capture: Capture;
	origin: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Kinds as typed: separated by spaces or commas, each put under `custom.` unless it is `*`; or the first that isn't a kind. */
export function parseKinds(text: string): { kinds: string[] } | { bad: string } {
	const kinds: string[] = [];
	for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
		const k = raw === '*' || raw.startsWith('custom.') ? raw : `custom.${raw}`;
		if (!isKindPattern(k)) return { bad: raw };
		kinds.push(k);
	}
	return { kinds: [...new Set(kinds)].slice(0, 50) };
}

/** A whole number from a form field, between 1 and `most`; null for an empty field, undefined for anything else. */
function count(v: unknown, most: number | null): number | null | undefined {
	const s = String(v ?? '').trim();
	if (!s) return null;
	if (!/^\d{1,9}$/.test(s)) return undefined;
	const n = Number(s);
	return n >= 1 && (most === null || n <= most) ? n : undefined;
}

export class EventRoutes<C extends TeamCtx> {
	private forms = new OnceForms<string>();
	/** A secret, shown once on the source page a create or a rotate redirects to. */
	private secrets = new Flashes<{ secret: string; rotated: boolean }>();
	private tests = new Flashes<Outcome>();

	constructor(
		private events: EventsKit,
		private store: Store,
		private entitlements: Entitlements,
		private kit: PageKit<C>
	) {}

	/** Handles a signed-in request under /events; false when the path isn't one of these. */
	async handle(c: C, method: string, p: string, body: Record<string, unknown>): Promise<boolean> {
		if (p !== '/events' && !p.startsWith('/events/')) return false;
		const user = c.auth!.user;
		const done = async (work: unknown) => {
			await work;
			return true;
		};
		if (method === 'GET' && (p === '/events' || p === '/events/')) return done(this.index(c));

		const m = /^\/events\/([a-z0-9][a-z0-9._-]{0,252})(\/.*)?$/.exec(p);
		const org = m ? await this.store.orgBySlug(m[1]!) : undefined;
		const role = org ? await this.store.orgRole(org.id, user.id) : undefined;
		// Not a member: as if the fleet weren't there.
		if (!m || !org || !role) return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
		const ents = await this.entitlements.of(org.id, { userId: user.id });
		if (!ents.events.on) {
			const by = ents.events.by ? (await this.store.getUser(ents.events.by))?.name : undefined;
			return done(this.kit.page(c, 'Events', eventsOff({ org, events: ents.events }, by), { status: 403, active: 'events' }));
		}
		const v = await this.view(org, role, ents.events, ents['events.send']);
		const rest = m[2] ?? '';
		const manage = canManageSources(role);
		const adminsOnly = () => done(this.kit.message(c, 403, 'Owners and admins only', 'Only an owner or admin of this fleet can change its sources.'));

		if (method === 'GET' && (rest === '' || rest === '/')) return done(this.fleetPage(c, v));
		if (method === 'GET' && rest === '/limits') return done(this.limits(c, v, { saved: c.url.searchParams.has('saved') }));
		if (method === 'POST' && rest === '/limits') return manage ? done(this.saveLimits(c, v, body)) : adminsOnly();
		if (method === 'GET' && rest === '/new') return manage ? done(this.kit.page(c, 'Add a source', addSourcePage(v), { active: 'events' })) : adminsOnly();
		if (method === 'GET' && rest === '/new/custom') return manage ? done(this.newSource(c, v)) : adminsOnly();
		if (method === 'POST' && rest === '/sources') return manage ? done(this.create(c, v, body)) : adminsOnly();

		const r = /^\/s\/([0-9a-f-]{36})\/([a-z]+)$/.exec(rest);
		const source = r && UUID.test(r[1]!) ? await this.events.store.get(org.id, r[1]!) : undefined;
		if (!r || !source) return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
		const action = r[2]!;
		if (method === 'GET' && SOURCE_TABS.includes(action as SourceTab)) return done(this.sourcePage(c, v, source, action as SourceTab));
		if (method !== 'POST') return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
		if (!manage) return adminsOnly();
		if (action === 'rotate') return done(this.rotate(c, v, source, body));
		if (action === 'pause' || action === 'resume') return done(this.pause(c, v, source, action === 'pause'));
		if (action === 'test') return done(this.test(c, v, source));
		if (action === 'accepts') return done(this.saveAccepts(c, v, source, body));
		if (action === 'limits') return done(this.saveSourceLimits(c, v, source, body));
		if (action === 'delete') return done(this.remove(c, v, source));
		return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
	}

	private async view(org: Organization, role: OrgRole, events: Entitlement<'events'>, send: Entitlement<'events.send'>): Promise<FleetView> {
		const policy = (await this.store.listOrgFeatures(org.id)).find((f) => f.feature === 'events.send');
		return {
			org,
			role,
			address: `${this.events.origin}/f/${await this.events.store.hookId(org.id)}`,
			events,
			// Ships send nothing until an owner or admin allows it (docs/events.md, "Ships sending events").
			send: { allowed: send.on || send.reason === 'off_by_org', on: send.on && policy?.enabled === true, kinds: send.limits.kinds ?? [] },
			ships: (await this.store.grants.reach(org)).length
		};
	}

	private base(v: FleetView, s?: EventSource) {
		return `/events/${v.org.slug}${s ? `/s/${s.id}` : ''}`;
	}

	private audit(c: C, kind: string, v: FleetView, detail: Record<string, unknown> = {}) {
		return this.store.audit(kind, { userId: c.auth!.user.id, ip: c.ip, detail: { org: v.org.id, ...detail } });
	}

	private async index(c: C) {
		const fleets = await this.store.orgsOf(c.auth!.user.id);
		if (fleets.length === 1) return this.kit.redirect(c, `/events/${fleets[0]!.slug}`);
		this.kit.page(c, 'Events', fleetsPage(fleets), { active: 'events' });
	}

	private async fleetPage(c: C, v: FleetView) {
		const now = this.events.store.now();
		const [sources, today, admins] = await Promise.all([
			this.events.store.list(v.org.id),
			this.events.store.acceptedSince(v.org.id, now - (now % 86_400_000)),
			this.store.orgAdmins(v.org.id)
		]);
		this.kit.page(c, 'Events', eventsPage(v, { sources, today, admins }), { active: 'events' });
	}

	// ---- adding a source ----

	private newSource(c: C, v: FleetView, o: { error?: string; values?: { name?: string; kinds?: string }; status?: number } = {}) {
		const once = this.forms.issue(c.auth!.session.id);
		this.kit.page(c, 'Add a source', customSetupPage(v, { once, error: o.error, values: o.values }), { active: 'events', status: o.status });
	}

	private async create(c: C, v: FleetView, body: Record<string, unknown>) {
		const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
		const kindsText = String(body.kinds ?? '').slice(0, 600);
		const again = (error: string, status = 400) => this.newSource(c, v, { error, values: { name, kinds: kindsText }, status });
		if (!isPreset(body.preset)) return again('Pick a preset.');
		if (!name) return again('Give the source a name.');
		const kinds = parseKinds(kindsText);
		if ('bad' in kinds) return again(`“${kinds.bad}” isn’t a kind: lower-case words with dots, such as deploy.finished or deploy.*.`);
		const preset = body.preset;
		const made = this.forms.run(body.once, c.auth!.session.id, async () => {
			const most = v.events.limits.sources;
			if (most !== null && (await this.events.store.count(v.org.id)) >= most) return 'full';
			const { source, secret } = await this.events.store.create(v.org.id, {
				preset,
				name,
				accept: { kinds: kinds.kinds.length ? kinds.kinds : [`${preset}.*`] },
				limits: { ...SOURCE_CEILINGS },
				createdBy: c.auth!.user.id
			});
			await this.audit(c, 'events.source.created', v, { source: source.id, preset, name });
			return `${this.base(v, source)}/setup?shown=${this.secrets.put(c.auth!.session.id, { secret, rotated: false })}`;
		});
		if (!made) return this.kit.message(c, 409, 'Not made', html`This form is out of date. <a href="${this.base(v)}/new">Add a source</a> again.`);
		const result = await made;
		if (result === 'full') return again(`This fleet has all the sources its plan allows (${v.events.limits.sources}).`, 403);
		this.kit.redirect(c, result);
	}

	// ---- a source ----

	private async sourcePage(c: C, v: FleetView, s: EventSource, tab: SourceTab) {
		const session = c.auth!.session.id;
		const q = c.url.searchParams;
		const saved = q.has('saved');
		let body;
		if (tab === 'setup') {
			const createdBy = s.created_by ? (await this.store.getUser(s.created_by))?.name : undefined;
			body = sourceSetupPage(v, s, { shown: this.secrets.take(q.get('shown'), session), tested: this.tests.take(q.get('tested'), session), createdBy });
		} else if (tab === 'accepts') body = sourceAcceptsPage(v, s, { saved });
		else if (tab === 'limits') {
			const now = this.events.store.now();
			body = sourceLimitsPage(v, s, { saved, today: await this.events.store.acceptedSince(v.org.id, now - (now % 86_400_000), s.id) });
		} else body = sourceReceiptsPage(v, s, await this.events.store.receipts(s.id, v.events.limits.retention_days));
		this.kit.page(c, s.name, body, { active: 'events' });
	}

	private async rotate(c: C, v: FleetView, s: EventSource, body: Record<string, unknown>) {
		if (s.previous_until !== null && s.previous_until > this.events.store.now() && body.confirm !== '1') {
			const createdBy = s.created_by ? (await this.store.getUser(s.created_by))?.name : undefined;
			return this.kit.page(c, s.name, sourceSetupPage(v, s, { createdBy, confirmRotate: true }), { status: 409, active: 'events' });
		}
		const secret = await this.events.store.rotate(v.org.id, s.id);
		if (!secret) return this.kit.message(c, 404, 'Not found', 'There is nothing here.');
		await this.audit(c, 'events.source.rotated', v, { source: s.id });
		this.kit.redirect(c, `${this.base(v, s)}/setup?shown=${this.secrets.put(c.auth!.session.id, { secret, rotated: true })}`);
	}

	private async pause(c: C, v: FleetView, s: EventSource, paused: boolean) {
		await this.events.store.setPaused(v.org.id, s.id, paused);
		await this.audit(c, paused ? 'events.source.paused' : 'events.source.resumed', v, { source: s.id });
		this.kit.redirect(c, `${this.base(v, s)}/setup`);
	}

	private async test(c: C, v: FleetView, s: EventSource) {
		const outcome = await this.events.capture.sendTest(v.org.id, s.id);
		if (!outcome) return this.kit.message(c, 409, 'Not sent', 'This source’s secret can’t be opened on this gateway. Rotate it to make a new one.');
		this.kit.redirect(c, `${this.base(v, s)}/setup?tested=${this.tests.put(c.auth!.session.id, outcome)}`);
	}

	private async remove(c: C, v: FleetView, s: EventSource) {
		await this.events.store.remove(v.org.id, s.id);
		await this.audit(c, 'events.source.deleted', v, { source: s.id, name: s.name });
		this.kit.redirect(c, this.base(v));
	}

	private async saveAccepts(c: C, v: FleetView, s: EventSource, body: Record<string, unknown>) {
		const text = String(body.kinds ?? '').slice(0, 600);
		const kinds = parseKinds(text);
		if ('bad' in kinds || !kinds.kinds.length) {
			const error = 'bad' in kinds ? `“${kinds.bad}” isn’t a kind: lower-case words with dots, such as deploy.finished or deploy.*.` : 'List at least one kind.';
			return this.kit.page(c, s.name, sourceAcceptsPage(v, s, { error, kinds: text }), { status: 400, active: 'events' });
		}
		await this.events.store.update(v.org.id, s.id, { accept: { kinds: kinds.kinds } });
		await this.audit(c, 'events.source.changed', v, { source: s.id, accept: kinds.kinds });
		this.kit.redirect(c, `${this.base(v, s)}/accepts?saved`);
	}

	private async saveSourceLimits(c: C, v: FleetView, s: EventSource, body: Record<string, unknown>) {
		const limits = {} as SourceLimits;
		for (const k of Object.keys(SOURCE_CEILINGS) as (keyof SourceLimits)[]) {
			const n = count(body[k], SOURCE_CEILINGS[k]);
			if (typeof n !== 'number') {
				const now = this.events.store.now();
				const today = await this.events.store.acceptedSince(v.org.id, now - (now % 86_400_000), s.id);
				return this.kit.page(c, s.name, sourceLimitsPage(v, s, { today, error: 'Each limit is a whole number from 1 up to the most it shows.' }), { status: 400, active: 'events' });
			}
			limits[k] = n;
		}
		await this.events.store.update(v.org.id, s.id, { limits });
		await this.audit(c, 'events.source.changed', v, { source: s.id, limits });
		this.kit.redirect(c, `${this.base(v, s)}/limits?saved`);
	}

	// ---- the fleet's limits ----

	private async limits(c: C, v: FleetView, o: { saved?: boolean; error?: string; status?: number }) {
		const [plan, own] = await Promise.all([this.entitlements.beyondOrg(v.org.id), this.store.listOrgFeatures(v.org.id)]);
		const limits = own.find((f) => f.feature === 'events')?.limits ?? {};
		this.kit.page(c, 'Event limits', limitsPage(v, { plan: plan.events, own: limits, saved: o.saved, error: o.error }), { active: 'events', status: o.status });
	}

	private async saveLimits(c: C, v: FleetView, body: Record<string, unknown>) {
		const plan = (await this.entitlements.beyondOrg(v.org.id)).events;
		const limits: Record<string, number> = {};
		for (const k of ['sources', 'events_per_day', 'retention_days'] as const) {
			const n = count(body[k], plan.limits[k]);
			if (n === undefined) return this.limits(c, v, { error: 'Each limit is a whole number from 1 up to what the plan allows, or empty for the plan’s own.', status: 400 });
			if (n !== null) limits[k] = n;
		}
		const own = (await this.store.listOrgFeatures(v.org.id)).find((f) => f.feature === 'events');
		await this.entitlements.setOrgFeature(v.org.id, 'events', { enabled: true, limits, why: own?.why ?? '', by: c.auth!.user.id });
		const shipsSend = body.ships_send === '1';
		if (v.send.allowed && shipsSend !== v.send.on) {
			await this.entitlements.setOrgFeature(v.org.id, 'events.send', {
				enabled: shipsSend,
				limits: {},
				why: shipsSend ? '' : 'Ships send nothing until an owner or admin allows it.',
				by: c.auth!.user.id
			});
		}
		await this.audit(c, 'events.limits.changed', v, { limits, shipsSend: v.send.allowed && shipsSend });
		this.kit.redirect(c, `${this.base(v)}/limits?saved`);
	}
}

