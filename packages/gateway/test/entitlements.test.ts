// Entitlements (docs/design.md, "Entitlements"): the catalogue, plans as code, and the resolver, layer
// by layer and then every combination of layers at once; then the beta plan, which must give everyone
// exactly what the hard-coded quotas and the admin-only check gave before.
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { FEATURE_KEYS, FEATURES, isFeature, type FeatureKey, type FeatureSpec } from '../src/entitlements/catalogue.js';
import { PLANS, planOf, type Grant } from '../src/entitlements/plans.js';
import { allows, fits, resolve, type Entitlement, type Gateway, type Override, type Policy, type Reason, type Subject } from '../src/entitlements/resolve.js';
import { Entitlements, gatewayOffers } from '../src/entitlements/service.js';
import { openPglite, type Db } from '../src/db.js';
import { REGIONS, SIZES } from '../src/hosted/catalog.js';
import { Store, type OrgRole } from '../src/store.js';
import { Teams } from '../src/teams/service.js';

const everything = new Set(FEATURE_KEYS);
const gateway = (offers: Iterable<FeatureKey> = everything, free: Iterable<FeatureKey> = []): Gateway => ({ offers: new Set(offers), free: new Set(free) });
const subject = (s: Partial<Subject> & { plan?: string; suspended?: boolean } = {}): Subject => ({
	gateway: s.gateway ?? gateway(),
	org: s.org ?? { plan: s.plan ?? 'beta', suspended: s.suspended ?? false },
	overrides: s.overrides ?? [],
	orgPolicy: s.orgPolicy ?? [],
	teamPolicy: s.teamPolicy,
	role: 'role' in s ? s.role : 'owner'
});
const override = (feature: string, state: Override['state'], limits: Record<string, unknown> = {}, reason = 'operator'): Override => ({ feature, state, limits, reason });
const policy = (feature: string, enabled: boolean, limits: Record<string, unknown> = {}, by: string | null = 'dev', why = 'because'): Policy => ({ feature, enabled, limits, why, by });
const one = <K extends FeatureKey>(key: K, s: Partial<Subject> & { plan?: string; suspended?: boolean } = {}): Entitlement<K> => resolve(subject(s))[key];

describe('the catalogue and the plans', () => {
	it('names every feature the build plan asks for, with stable keys', () => {
		expect(FEATURE_KEYS).toEqual([
			'remotes',
			'remotes.sealed',
			'cloud_firstmate',
			'cloud_second_mates',
			'ssh_second_mates',
			'own_cloud_machines',
			'teams',
			'knowledge',
			'knowledge.write',
			'knowledge.propose',
			'knowledge.publish',
			'reviews',
			'events',
			'events.send',
			'fleet_chat',
			'gateway_tools',
			'audit',
			'audit.export',
			'sso'
		]);
		expect(isFeature('remotes')).toBe(true);
		expect(isFeature('toString')).toBe(false);
		expect(isFeature('warp_drive')).toBe(false);
	});

	it('gives every plan only features and limits the catalogue knows, of the kind it says', () => {
		for (const [key, plan] of Object.entries(PLANS)) {
			for (const [feature, grant] of Object.entries(plan.features) as [string, Grant][]) {
				expect(isFeature(feature), `${key}: ${feature}`).toBe(true);
				const spec: FeatureSpec = FEATURES[feature as FeatureKey];
				for (const [name, value] of Object.entries(grant.limits ?? {})) {
					expect(spec.limits[name], `${key}: ${feature}.${name}`).toBeDefined();
					if (spec.limits[name] === 'list') expect(Array.isArray(value), `${key}: ${feature}.${name}`).toBe(true);
					else expect(Number.isSafeInteger(value) && (value as number) >= 0, `${key}: ${feature}.${name}`).toBe(true);
				}
				// Where a fleet starts is within the limit it starts under.
				for (const [name, value] of Object.entries(grant.starts ?? {})) {
					expect(spec.limits[name], `${key}: ${feature} starts ${name}`).toBeDefined();
					const limit = grant.limits?.[name];
					if (typeof limit === 'number') expect(value as number, `${key}: ${feature} starts ${name}`).toBeLessThanOrEqual(limit);
				}
			}
		}
	});

	it('keeps beta to exactly what everyone could do before plans', () => {
		expect(PLANS.beta.features).toEqual({
			remotes: { on: true, limits: { devices: 10, relay_sessions: 10 } },
			'remotes.sealed': { on: true },
			// And a monthly spend cap: $500 at most, from $25 (docs/hosted.md, "Monthly spend cap").
			cloud_firstmate: {
				on: 'invite',
				limits: { hosted_machines: 5, sizes: Object.keys(SIZES), regions: Object.keys(REGIONS), run_modes: ['auto', 'always'], monthly_spend: 50_000 },
				starts: { monthly_spend: 2_500 }
			},
			cloud_second_mates: {
				on: 'invite',
				limits: { hosted_machines: 5, sizes: Object.keys(SIZES), regions: Object.keys(REGIONS), run_modes: ['auto', 'always'], monthly_spend: 50_000, mates: 30, mate_keys: 10 },
				starts: { monthly_spend: 2_500 }
			},
			teams: { on: true, limits: { teams: 10, invites: 50 } },
			knowledge: { on: true },
			// Crews file and propose ontology changes; publishing waits for a team's owner or admin.
			'knowledge.write': { on: true },
			'knowledge.propose': { on: true },
			'knowledge.publish': { on: 'opt_in' },
			audit: { on: true }
		});
	});

	it('builds each paid plan on the one below it, and lets self-hosted run everything', () => {
		const has = (plan: keyof typeof PLANS) => Object.keys(PLANS[plan].features);
		expect(has('free').every((k) => has('team').includes(k))).toBe(true);
		expect(has('team').every((k) => has('enterprise').includes(k))).toBe(true);
		expect(has('enterprise')).toEqual(expect.arrayContaining(['sso', 'own_cloud_machines', 'audit.export']));
		expect(has('team')).not.toContain('sso');
		expect(has('free')).not.toContain('teams');
		expect(has('self_hosted').sort()).toEqual([...FEATURE_KEYS].sort());
		expect(planOf('beta')).toBe(PLANS.beta);
		expect(planOf('gold')).toBeUndefined();
		expect(planOf('constructor')).toBeUndefined();
	});
});

describe('the resolver, layer by layer', () => {
	it('turns off what this gateway does not run, first of all, keeping the plan’s limits', () => {
		const r = one('remotes', { gateway: gateway([]), suspended: false });
		expect(r).toEqual({ on: false, reason: 'not_on_this_gateway', limits: { devices: 10, relay_sessions: 10 } });
		// Even before suspension or the plan.
		expect(one('sso', { gateway: gateway([]), suspended: true }).reason).toBe('not_on_this_gateway');
	});

	it('takes everything away from a suspended fleet, limits too', () => {
		const r = resolve(subject({ suspended: true }));
		for (const key of FEATURE_KEYS) expect(r[key]).toMatchObject({ on: false, reason: 'suspended' });
		expect(r.remotes.limits).toEqual({ devices: 0, relay_sessions: 0 });
		expect(r.cloud_firstmate.limits).toEqual({ hosted_machines: 0, sizes: [], regions: [], run_modes: [], monthly_spend: 0 });
		// The operator inviting it to a feature doesn't bring it back.
		expect(one('cloud_firstmate', { suspended: true, overrides: [override('cloud_firstmate', 'on')] }).reason).toBe('suspended');
	});

	it('lets the operator take one feature away, with their reason, limits too', () => {
		const r = one('remotes', { overrides: [override('remotes', 'off', {}, 'abuse report')] });
		expect(r).toEqual({ on: false, reason: 'suspended', why: 'abuse report', limits: { devices: 0, relay_sessions: 0 } });
	});

	it('leaves out what the plan does not include, with no quota at all', () => {
		expect(one('fleet_chat')).toEqual({ on: false, reason: 'not_in_plan', limits: {} });
		expect(one('events')).toEqual({ on: false, reason: 'not_in_plan', limits: { sources: 0, events_per_day: 0, retention_days: 0, queue_per_ship: 0 } });
		expect(one('gateway_tools')).toEqual({ on: false, reason: 'not_in_plan', limits: { tools: 0, calls_per_min: 0 } });
		expect(one('teams', { plan: 'free' }).limits).toEqual({ teams: 0, members: 0, invites: 0 });
	});

	it('includes nothing in a plan this gateway does not know', () => {
		const r = resolve(subject({ plan: 'gold' }));
		for (const key of FEATURE_KEYS) expect(r[key].reason).toBe('not_in_plan');
	});

	it('lets the operator invite a fleet to a feature beyond its plan, unlimited unless they say', () => {
		expect(one('fleet_chat', { overrides: [override('fleet_chat', 'on')] })).toEqual({ on: true, limits: {} });
		expect(one('events', { overrides: [override('events', 'on')] })).toEqual({ on: true, limits: { sources: null, events_per_day: null, retention_days: null, queue_per_ship: null } });
		expect(one('gateway_tools', { overrides: [override('gateway_tools', 'on', { calls_per_min: 60 })] }).limits).toEqual({ tools: null, calls_per_min: 60 });
	});

	it('keeps an invite-only feature off without an invite, but with the plan’s quotas', () => {
		const r = one('cloud_firstmate');
		expect(r).toMatchObject({ on: false, reason: 'invite_only' });
		expect(r.limits.hosted_machines).toBe(5);
		expect(one('cloud_firstmate', { overrides: [override('cloud_firstmate', 'on')] }).on).toBe(true);
		// A gateway that runs it at no cost still needs the invite: it only lifts the spend cap.
		const free = one('cloud_firstmate', { gateway: gateway(everything, ['cloud_firstmate']) });
		expect(free).toMatchObject({ on: false, reason: 'invite_only', limits: { monthly_spend: null } });
		expect(one('cloud_second_mates', { gateway: gateway(everything, ['cloud_firstmate']) }).reason).toBe('invite_only');
	});

	it('keeps an opt-in feature off until an owner or admin, or the operator, switches it on', () => {
		expect(one('knowledge.publish')).toEqual({ on: false, reason: 'not_switched_on', limits: {} });
		expect(one('knowledge.publish', { teamPolicy: [policy('knowledge.publish', true)] }).on).toBe(true);
		expect(one('knowledge.publish', { orgPolicy: [policy('knowledge.publish', true)] }).on).toBe(true);
		expect(one('knowledge.publish', { overrides: [override('knowledge.publish', 'on')] }).on).toBe(true);
		// Switched on for the fleet, a team can still switch it off for itself.
		expect(one('knowledge.publish', { orgPolicy: [policy('knowledge.publish', true)], teamPolicy: [policy('knowledge.publish', false, {}, 'team-admin')] })).toMatchObject({ on: false, reason: 'off_by_team', by: 'team-admin' });
		// Plans that include it outright have it on from the start.
		expect(one('knowledge.publish', { plan: 'team' }).on).toBe(true);
	});

	it('lets the operator set a custom quota, above the plan too, without switching anything', () => {
		const r = one('remotes', { overrides: [override('remotes', null, { devices: 25 })] });
		expect(r).toEqual({ on: true, limits: { devices: 25, relay_sessions: 10 } });
		expect(one('cloud_firstmate', { overrides: [override('cloud_firstmate', null, { hosted_machines: 1 })] })).toMatchObject({ on: false, reason: 'invite_only', limits: { hosted_machines: 1 } });
	});

	it('lets an org switch a feature off, saying who and why', () => {
		const r = one('remotes', { orgPolicy: [policy('remotes', false, {}, 'u-dev', 'We use our own VPN.')] });
		expect(r).toEqual({ on: false, reason: 'off_by_org', by: 'u-dev', why: 'We use our own VPN.', limits: { devices: 10, relay_sessions: 10 } });
	});

	it('never lets an org switch on beyond its plan or the operator', () => {
		expect(one('events', { orgPolicy: [policy('events', true)] }).reason).toBe('not_in_plan');
		expect(one('cloud_firstmate', { orgPolicy: [policy('cloud_firstmate', true)] }).reason).toBe('invite_only');
		expect(one('remotes', { overrides: [override('remotes', 'off')], orgPolicy: [policy('remotes', true)] }).reason).toBe('suspended');
		expect(one('remotes', { orgPolicy: [policy('remotes', true, { devices: 50 })] }).limits.devices).toBe(10);
	});

	it('lets an org narrow limits, never widen them', () => {
		const r = one('cloud_firstmate', {
			overrides: [override('cloud_firstmate', 'on')],
			orgPolicy: [policy('cloud_firstmate', true, { hosted_machines: 2, sizes: ['small', 'huge'], regions: [] })]
		});
		expect(r).toEqual({ on: true, limits: { hosted_machines: 2, sizes: ['small'], regions: [], run_modes: ['auto', 'always'], monthly_spend: 50_000 } });
		// A limit the plan leaves unlimited takes the org's.
		expect(one('teams', { orgPolicy: [policy('teams', true, { members: 12 })] }).limits).toEqual({ teams: 10, members: 12, invites: 50 });
	});

	it('lets a team switch off what its org allows', () => {
		const r = one('teams', { teamPolicy: [policy('teams', false, {}, 'u-lead', 'Invite-only team.')] });
		expect(r).toMatchObject({ on: false, reason: 'off_by_team', by: 'u-lead', why: 'Invite-only team.' });
	});

	it('keeps knowledge.propose and knowledge.publish off for a team that had already switched off knowledge.write, with no row of their own yet', () => {
		const wroteOff = [policy('knowledge.write', false, {}, 'u-lead', 'Crews stay read-only.')];
		expect(one('knowledge.propose', { plan: 'team', teamPolicy: wroteOff })).toMatchObject({ on: false, reason: 'off_by_team', by: 'u-lead', why: 'Crews stay read-only.' });
		expect(one('knowledge.publish', { plan: 'team', teamPolicy: wroteOff })).toMatchObject({ on: false, reason: 'off_by_team', by: 'u-lead', why: 'Crews stay read-only.' });
		// A team's own row for propose or publish, once it has one, always wins over the write fallback.
		const wroteOffButProposeOn = [...wroteOff, policy('knowledge.propose', true, {}, 'u-lead')];
		expect(one('knowledge.propose', { plan: 'team', teamPolicy: wroteOffButProposeOn }).on).toBe(true);
		// A team that never touched knowledge.write either keeps today's behaviour: the plan's default.
		expect(one('knowledge.propose', { plan: 'team' }).on).toBe(true);
	});

	it('lets a team switch on, within the plan, what its org switched off (the captain’s call)', () => {
		const orgOff = [policy('knowledge', false, { documents: 5 })];
		expect(one('knowledge', { orgPolicy: orgOff }).reason).toBe('off_by_org');
		expect(one('knowledge', { orgPolicy: orgOff, teamPolicy: [] }).reason).toBe('off_by_org');
		const r = one('knowledge', { orgPolicy: orgOff, teamPolicy: [policy('knowledge', true, { documents: 500 })] });
		// Its own setting replaces the org's for this team, limits too, under the plan's.
		expect(r).toEqual({ on: true, limits: { documents: 500, ask_ai_cap: null } });
		expect(one('teams', { teamPolicy: [policy('teams', true, { invites: 80 })] }).limits.invites).toBe(50);
	});

	it('never lets a team switch on beyond the plan or the operator', () => {
		expect(one('events', { teamPolicy: [policy('events', true)] }).reason).toBe('not_in_plan');
		expect(one('knowledge', { overrides: [override('knowledge', 'off')], teamPolicy: [policy('knowledge', true)] }).reason).toBe('suspended');
		expect(one('knowledge', { gateway: gateway([]), teamPolicy: [policy('knowledge', true)] }).reason).toBe('not_on_this_gateway');
	});

	it('leaves fleet-wide features to the org, whatever a team says', () => {
		expect(one('remotes', { teamPolicy: [policy('remotes', false)] }).on).toBe(true);
		expect(one('remotes', { orgPolicy: [policy('remotes', false)], teamPolicy: [policy('remotes', true)] }).reason).toBe('off_by_org');
		expect(one('remotes', { teamPolicy: [policy('remotes', true, { devices: 1 })] }).limits.devices).toBe(10);
	});

	it('keeps admin features to owners and admins', () => {
		const audit = (role?: OrgRole) => one('audit', { plan: 'team', role });
		expect(audit('owner').on).toBe(true);
		expect(audit('admin').on).toBe(true);
		expect(audit('member').reason).toBe('needs_role');
		expect(audit('billing').reason).toBe('needs_role');
		// A Viewer is not a member at all.
		expect(audit(undefined).reason).toBe('needs_role');
		expect(one('teams', { role: undefined }).on).toBe(true);
	});

	it('ignores limits it cannot read and features and limits it does not know', () => {
		const r = resolve(
			subject({
				overrides: [override('remotes', null, { devices: -1, relay_sessions: 2.5, warp: 3 }), override('warp_drive', 'on')],
				orgPolicy: [policy('cloud_firstmate', true, { sizes: 'small', regions: [1], hosted_machines: '2' }), policy('warp_drive', false)]
			})
		);
		expect(r.remotes.limits).toEqual({ devices: 10, relay_sessions: 10 });
		expect(r.cloud_firstmate.limits.hosted_machines).toBe(5);
		expect(r.cloud_firstmate.limits.sizes).toEqual(Object.keys(SIZES));
		expect(Object.keys(r)).toEqual(FEATURE_KEYS);
	});

	it('never shares a list with the plan, so changing one result changes nothing else', () => {
		const a = one('cloud_firstmate', { overrides: [override('cloud_firstmate', 'on')] });
		(a.limits.sizes as string[]).push('huge');
		expect(PLANS.beta.features.cloud_firstmate.limits.sizes).toEqual(Object.keys(SIZES));
	});

	it('checks a count and a list', () => {
		expect(fits(null, 1_000)).toBe(true);
		expect(fits(2, 1)).toBe(true);
		expect(fits(2, 2)).toBe(false);
		expect(fits(0, 0)).toBe(false);
		expect(allows(null, 'large')).toBe(true);
		expect(allows(['small'], 'small')).toBe(true);
		expect(allows(['small'], 'large')).toBe(false);
		expect(allows([], 'small')).toBe(false);
	});
});

describe('the resolver, every combination', () => {
	// Every plan, operator say, org and team setting, role, suspension and gateway, for every feature:
	// on exactly when every layer allows it, off for the first that doesn't, and never more than the
	// plan and the operator allow.
	const plans = [...Object.keys(PLANS), 'unknown'];
	const states = ['none', 'on', 'off', 'limits'] as const;
	const settings = ['none', 'on', 'off'] as const;
	const roles: (OrgRole | undefined)[] = ['owner', 'admin', 'billing', 'member', undefined];

	it('agrees with the layers, in order', () => {
		const opLimits: Record<string, unknown> = { devices: 3, hosted_machines: 99, sizes: ['small'] };
		const wrong: string[] = [];
		let checked = 0;
		for (const plan of plans)
			for (const suspended of [false, true])
				for (const offered of [true, false])
					for (const free of [false, true])
						for (const op of states)
							for (const org of settings)
								for (const team of settings)
									for (const role of roles) {
										const r = resolve({
											gateway: gateway(offered ? everything : [], free ? everything : []),
											org: { plan, suspended },
											overrides: op === 'none' ? [] : FEATURE_KEYS.map((k) => override(k, op === 'limits' ? null : op, opLimits)),
											orgPolicy: org === 'none' ? [] : FEATURE_KEYS.map((k) => policy(k, org === 'on', { relay_sessions: 4, teams: 2 }, 'org-admin')),
											teamPolicy: team === 'none' ? undefined : FEATURE_KEYS.map((k) => policy(k, team === 'on', { invites: 7, documents: 9 }, 'team-admin')),
											role
										});
										for (const key of FEATURE_KEYS) {
											const at = `${plan} suspended=${suspended} offered=${offered} free=${free} op=${op} org=${org} team=${team} role=${role} ${key}`;
											const spec: FeatureSpec = FEATURES[key];
											const grant = planOf(plan)?.features[key];
											const opState = op === 'on' || op === 'off' ? op : null;
											const teamDecides = spec.team && team !== 'none';
											const setting = teamDecides ? team : org;
											const expected: Reason | undefined = !offered
												? 'not_on_this_gateway'
												: suspended || opState === 'off'
													? 'suspended'
													: !grant && opState !== 'on'
														? 'not_in_plan'
														: grant?.on === 'invite' && opState !== 'on'
															? 'invite_only'
															: setting === 'off'
																? teamDecides
																	? 'off_by_team'
																	: 'off_by_org'
																: grant?.on === 'opt_in' && opState !== 'on' && setting !== 'on'
																	? 'not_switched_on'
																	: spec.roles && !(role && spec.roles.includes(role))
																	? 'needs_role'
																	: undefined;
											const got = r[key];
											if (got.on !== (expected === undefined) || got.reason !== expected) wrong.push(`${at}: ${got.on} ${got.reason}, not ${expected}`);
											if (expected === 'off_by_team' && got.by !== 'team-admin') wrong.push(`${at}: by ${got.by}`);
											if (expected === 'off_by_org' && got.by !== 'org-admin') wrong.push(`${at}: by ${got.by}`);

											const granted = !suspended && opState !== 'off' && (!!grant || opState === 'on');
											for (const [name, kind] of Object.entries(spec.limits)) {
												const value = (got.limits as Record<string, number | readonly string[] | null>)[name];
												if (!granted) {
													if (kind === 'list' ? !Array.isArray(value) || value.length : value !== 0) wrong.push(`${at}: ${name} ${value}, not none`);
													continue;
												}
												// Machines that cost the gateway nothing have no spend to cap.
												if (kind === 'cents' && free) {
													if (value !== null) wrong.push(`${at}: ${name} ${value}, not uncapped`);
													continue;
												}
												const ceiling = ((op === 'none' ? undefined : opLimits[name]) ?? grant?.limits?.[name] ?? null) as number | readonly string[] | null;
												if (ceiling === null) continue;
												const within = kind === 'list' ? (value as string[]).every((v) => (ceiling as readonly string[]).includes(v)) : (value as number) <= (ceiling as number);
												if (!within) wrong.push(`${at}: ${name} ${value} beyond ${ceiling}`);
											}
										}
										checked++;
									}
		expect(wrong.slice(0, 20)).toEqual([]);
		expect(checked).toBe(plans.length * 2 * 2 * 2 * states.length * settings.length * settings.length * roles.length);
	});
});

describe('what a gateway runs', () => {
	it('runs remotes, teams and fleet chat always, hosted machines with a provisioner, and team knowledge and reviews with Docket', () => {
		const plain = gatewayOffers({ docket: false });
		expect([...plain.offers].sort()).toEqual(['audit', 'fleet_chat', 'remotes', 'teams']);
		expect(plain.free.size).toBe(0);
		const aws = gatewayOffers({ provisioner: { kind: 'aws' }, docket: true });
		expect([...aws.offers].sort()).toEqual(['audit', 'cloud_firstmate', 'cloud_second_mates', 'fleet_chat', 'knowledge', 'knowledge.propose', 'knowledge.publish', 'knowledge.write', 'remotes', 'reviews', 'teams']);
		expect(aws.free.size).toBe(0);
		// Machines a local provisioner stands in cost nothing, so they have no spend to cap.
		expect([...gatewayOffers({ provisioner: { kind: 'local' }, docket: false }).free].sort()).toEqual(['cloud_firstmate', 'cloud_second_mates']);
	});

	it('runs remotes only with its remote-access module on', () => {
		expect([...gatewayOffers({ docket: false, remoteAccess: true, sealedRelay: true }).offers].sort()).toEqual(['audit', 'fleet_chat', 'remotes', 'remotes.sealed', 'teams']);
		expect([...gatewayOffers({ docket: false, remoteAccess: false, sealedRelay: true }).offers].sort()).toEqual(['audit', 'fleet_chat', 'teams']);
	});
});

describe('entitlements from the database', { timeout: 30_000 }, () => {
	let db: Db;
	let store: Store;
	const aws = gatewayOffers({ provisioner: { kind: 'aws' }, docket: true });
	beforeEach(async () => {
		db = await openPglite();
		store = new Store(db);
		return () => db.close();
	}, 30_000);

	it('gives every fleet on beta the quotas from before plans', async () => {
		const priya = await store.createUser('Priya', false);
		const r = await new Entitlements(store, aws).personal(priya.id);
		// The constants these replace: MAX_DEVICES, MAX_RELAY_SESSIONS, MAX_HOSTED, MAX_MATES, MAX_SSH_KEYS, MAX_TEAMS_MADE, MAX_LIVE_INVITES.
		expect(r.remotes).toEqual({ on: true, limits: { devices: 10, relay_sessions: 10 } });
		expect(r.cloud_firstmate.limits.hosted_machines).toBe(5);
		expect(r.cloud_second_mates.limits).toMatchObject({ hosted_machines: 5, mates: 30, mate_keys: 10 });
		expect(r.teams).toEqual({ on: true, limits: { teams: 10, members: null, invites: 50 } });
		expect(r.knowledge.on).toBe(true);
		// Crews file and propose; publishing ontology changes is off until an owner or admin switches it on.
		expect([r['knowledge.write'].on, r['knowledge.propose'].on]).toEqual([true, true]);
		expect(r['knowledge.publish']).toMatchObject({ on: false, reason: 'not_switched_on' });
		// Nothing else: Fleetyard runs none of it yet, and beta doesn't include it.
		for (const key of ['events', 'fleet_chat', 'gateway_tools', 'reviews', 'sso'] as const) expect(r[key].on).toBe(false);
		const anywhere = resolve({ gateway: gateway(), org: { plan: (await store.personalOrg(priya.id)).plan, suspended: false }, overrides: [], orgPolicy: [], role: 'owner' });
		for (const key of ['events', 'fleet_chat', 'gateway_tools', 'reviews', 'sso'] as const) expect(anywhere[key].reason).toBe('not_in_plan');
	});

	it('lets admins, and only admins, make hosted machines, on AWS or a local stand-in', async () => {
		const admin = await store.createUser('Admin', true);
		const user = await store.createUser('Someone', false);
		const ent = new Entitlements(store, aws);
		for (const key of ['cloud_firstmate', 'cloud_second_mates'] as const) {
			expect((await ent.personal(admin.id))[key].on).toBe(true);
			expect((await ent.personal(user.id))[key]).toMatchObject({ on: false, reason: 'invite_only' });
		}
		// A local stand-in is still only the admins'; a gateway with no provisioner offers it to nobody.
		const local = new Entitlements(store, gatewayOffers({ provisioner: { kind: 'local' }, docket: false }));
		for (const key of ['cloud_firstmate', 'cloud_second_mates'] as const) {
			expect((await local.personal(user.id))[key]).toMatchObject({ on: false, reason: 'invite_only' });
			expect((await local.personal(admin.id))[key].on).toBe(true);
		}
		expect((await new Entitlements(store, gatewayOffers({ docket: false })).personal(admin.id)).cloud_firstmate.reason).toBe('not_on_this_gateway');
	});

	it('gives admins from before plans their override at start-up, once, and keeps what the operator set since', async () => {
		const admin = await store.createUser('Admin', false);
		await db.query('update users set is_admin = true where id = $1', [admin.id]);
		const ent = new Entitlements(store, aws);
		expect((await ent.personal(admin.id)).cloud_firstmate.on).toBe(false);
		await store.backfillAdminMachines();
		await store.backfillAdminMachines();
		const org = await store.personalOrg(admin.id);
		expect(await store.listOverrides(org.id)).toEqual(
			expect.arrayContaining([
				{ feature: 'cloud_firstmate', state: 'on', limits: {}, reason: 'An admin before plans' },
				{ feature: 'cloud_second_mates', state: 'on', limits: {}, reason: 'An admin before plans' }
			])
		);
		expect((await ent.personal(admin.id)).cloud_firstmate.on).toBe(true);
		await db.query("update operator_overrides set state = 'off', reason = 'paused' where org_id = $1 and feature = 'cloud_firstmate'", [org.id]);
		await store.backfillAdminMachines();
		expect((await ent.personal(admin.id)).cloud_firstmate).toMatchObject({ on: false, reason: 'suspended', why: 'paused' });
	});

	it('reads overrides, org and team settings as they are now, and a team’s own wins for it', async () => {
		const dev = await store.createUser('Dev', false);
		const teams = new Teams(db);
		const team = (await teams.create('Payments', 'payments', { id: dev.id, emails: 'dev@larkspur.test' }, 10)) as Exclude<Awaited<ReturnType<Teams['create']>>, string>;
		const other = (await teams.create('Data', 'data', { id: dev.id, emails: 'dev@larkspur.test' }, 10)) as typeof team;
		expect(team.org_id).toBe(other.org_id);
		const ent = new Entitlements(store, aws);
		const set = (table: string, idColumn: string, id: string, feature: string, enabled: boolean, limits = '{}') =>
			db.query(`insert into ${table} (${idColumn}, feature, enabled, limits, why, set_by, set_at) values ($1,$2,$3,$4,'why',$5,1)
				on conflict (${idColumn}, feature) do update set enabled = excluded.enabled, limits = excluded.limits`, [id, feature, enabled, limits, dev.id]);

		await set('org_features', 'org_id', team.org_id, 'teams', true, '{"invites": 3}');
		expect((await ent.team(team)).teams.limits.invites).toBe(3);
		await set('org_features', 'org_id', team.org_id, 'knowledge', false);
		expect((await ent.team(team)).knowledge).toMatchObject({ on: false, reason: 'off_by_org', by: dev.id, why: 'why' });
		await set('team_features', 'team_id', team.id, 'knowledge', true);
		expect((await ent.team(team)).knowledge.on).toBe(true);
		// Only that team: its sibling still follows the org.
		expect((await ent.team(other)).knowledge.reason).toBe('off_by_org');
		await set('team_features', 'team_id', other.id, 'teams', false);
		expect((await ent.team(other)).teams.reason).toBe('off_by_team');

		await db.query("insert into operator_overrides (org_id, feature, state, limits, set_at) values ($1, 'teams', null, 'not json', 1)", [team.org_id]);
		expect((await ent.team(team)).teams.limits.invites).toBe(3);
		await db.query('update organizations set suspended_at = 1 where id = $1', [team.org_id]);
		expect((await ent.team(team)).knowledge.reason).toBe('suspended');
		// A member of the company fleet has their role; anyone else none.
		expect(await store.orgRole(team.org_id, dev.id)).toBe('owner');
		expect(await store.orgRole(team.org_id, crypto.randomUUID())).toBeUndefined();
	});

	it('gives nothing to a fleet that isn’t there', async () => {
		const r = await new Entitlements(store, aws).of(crypto.randomUUID());
		expect(r.remotes).toMatchObject({ on: false, reason: 'suspended', limits: { devices: 0 } });
	});
});
