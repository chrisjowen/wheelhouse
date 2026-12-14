// The demo's events (WHC_DEMO=1 with WHC_HOOKS_HOST, a loopback preview only): Larkspur Market's
// fleet has events on, three Custom (signed) sources, and a day of receipts. Every name is invented,
// and the sources' secrets are made here like any other's, so they are never shown.
import type { Entitlements } from '../entitlements/service.js';
import { SHIP_KINDS } from '../entitlements/plans.js';
import type { Demo } from '../teams/demo.js';
import { SOURCE_CEILINGS, type EventStore, type Outcome } from './sources.js';

const hour = 3_600_000;

/** Fills in Larkspur's events once; a fleet that has sources already is left as it is. */
export async function seedEventsDemo(events: EventStore, entitlements: Entitlements, demo: Demo): Promise<void> {
	const fleet = demo.fleetId;
	// Beta has no events until they reach ships: the operator's say switches them on for Larkspur, on team limits.
	await entitlements.setOverride(fleet, 'events', {
		state: 'on',
		limits: { sources: 25, events_per_day: 20_000, retention_days: 7, queue_per_ship: 1_000 },
		reason: 'The demo company tries events.',
		by: null
	});
	await entitlements.setOverride(fleet, 'events.send', { state: 'on', limits: { kinds: SHIP_KINDS }, reason: 'The demo company tries events.', by: null });
	await events.hookId(fleet);
	if ((await events.count(fleet)) > 0) return;

	const dev = demo.users.get('dev-kapoor')!.id;
	const tom = demo.users.get('tom-okafor')!.id;
	const make = (name: string, kinds: string[], by: string) =>
		events.create(fleet, { preset: 'custom', name, accept: { kinds }, limits: { ...SOURCE_CEILINGS }, createdBy: by });
	const deploys = (await make('Deploy bot', ['custom.deploy.*'], dev)).source;
	const nightly = (await make('Nightly checks', ['custom.ci.*'], tom)).source;
	const incidents = (await make('Incident script', ['custom.incident.opened', 'custom.incident.resolved'], dev)).source;
	await events.setPaused(fleet, incidents.id, true);

	const now = events.now();
	const rows: [string, number, string | null, string, Outcome, number][] = [];
	const add = (sourceId: string, ago: number, delivery: string | null, kind: string, outcome: Outcome, bytes: number) => rows.push([sourceId, now - ago, delivery, kind, outcome, bytes]);
	const services = ['checkout-service', 'payments-api', 'refunds-worker', 'web-storefront'];
	for (let i = 0; i < 18; i++) add(deploys.id, i * 1.3 * hour + 7 * 60_000, `dep-${4180 - i}`, 'custom.deploy.finished', 'accepted', 380 + ((i * 37) % 90));
	add(deploys.id, 2.2 * hour, 'dep-4171', 'custom.deploy.started', 'accepted', 344);
	add(deploys.id, 5.1 * hour, 'dep-4166', 'custom.deploy.finished', 'replay', 402);
	add(deploys.id, 9.4 * hour, 'dep-4161', 'custom.rollout.paused', 'held_back', 296);
	for (let i = 0; i < 4; i++) add(nightly.id, (3 + i * 6) * hour, `run-${services[i]}-${2290 - i}`, i === 1 ? 'custom.ci.failed' : 'custom.ci.passed', 'accepted', 512);
	for (let i = 0; i < 7; i++) add(nightly.id, (0.4 + i * 0.6) * hour, null, '', 'bad_signature', 498);
	add(nightly.id, 14 * hour, null, '', 'too_large', 1_050_112);
	add(incidents.id, 30 * hour, 'inc-88', 'custom.incident.opened', 'accepted', 611);
	add(incidents.id, 29 * hour, 'inc-88-r', 'custom.incident.resolved', 'accepted', 590);
	for (const [sourceId, at, delivery, kind, outcome, bytes] of rows) {
		await events.db.query('insert into event_receipts (at, org_id, source_id, delivery, kind, outcome, bytes, ships) values ($1,$2,$3,$4,$5,$6,$7,0)', [
			at,
			fleet,
			sourceId,
			delivery,
			kind,
			outcome,
			bytes
		]);
	}
}
