import { describe, expect, it } from 'vitest';
import {
	apiLabel,
	busiest,
	catalog,
	crewName,
	filedLately,
	knowledgeMap,
	neighbours,
	owners,
	shortName,
	splitTitle,
	unowned,
	type KnowledgeGraph
} from './knowledge-portal';

/** Knowledge's pictures, worked out from the team's graph. */

const g: KnowledgeGraph = {
	readAt: '2026-12-06T00:00:00Z',
	nodes: [
		{ id: 'repository.web', type: 'repository', title: 'web: the storefront' },
		{ id: 'repository.core', type: 'repository', title: 'core: the money' },
		{ id: 'service.shop', type: 'service', title: 'Shop (shop.test): the storefront' },
		{ id: 'service.pay', type: 'service', title: 'pay: takes payments' },
		{ id: 'service.mail', type: 'service', title: 'mail' },
		{ id: 'api.pay-create', type: 'api', title: 'Pay POST /v1/payments: take a payment' },
		{ id: 'datastore.pay-db', type: 'datastore', title: 'pay-db' },
		{ id: 'person.sam', type: 'person', title: 'Sam' },
		{ id: 'team.core', type: 'team', title: 'Core' }
	],
	links: [
		{ source: 'service.shop', rel: 'lives_in', target: 'repository.web' },
		{ source: 'service.pay', rel: 'lives_in', target: 'repository.core' },
		{ source: 'service.pay', rel: 'exposes', target: 'api.pay-create' },
		{ source: 'service.shop', rel: 'calls', target: 'api.pay-create' },
		{ source: 'service.pay', rel: 'depends_on', target: 'datastore.pay-db' },
		{ source: 'service.pay', rel: 'owned_by', target: 'team.core' },
		{ source: 'service.pay', rel: 'owned_by', target: 'person.sam' },
		{ source: 'service.shop', rel: 'owned_by', target: 'team.core' }
	]
};

describe('names', () => {
	it('splits a title into its name and what it is, and drops the brackets for a short name', () => {
		expect(splitTitle('pay: takes payments')).toEqual({ name: 'pay', about: 'takes payments' });
		expect(splitTitle('mail')).toEqual({ name: 'mail', about: '' });
		expect(shortName('Shop (shop.test): the storefront')).toBe('Shop');
	});

	it('reads an API’s method wherever its name has one', () => {
		expect(apiLabel('Pay POST /v1/payments')).toEqual({ method: 'POST', label: '/v1/payments' });
		expect(apiLabel('Docket Cloud public HTTP API')).toEqual({
			method: null,
			label: 'Docket Cloud public HTTP API'
		});
	});

	it('names a crew as people say it', () => {
		expect(crewName('firstmate crew kn-survey-docket (claude-code)')).toBe('kn-survey-docket');
		expect(crewName('crewmate wh-fleet (codex)')).toBe('wh-fleet');
		expect(crewName(null)).toBe('someone');
	});
});

describe('the catalogue', () => {
	it('gives each record its owner (a person before a team), its code and what it is part of', () => {
		const byId = new Map(catalog(g).map((e) => [e.id, e]));
		expect(byId.get('service.pay')?.owner?.id).toBe('person.sam');
		expect(byId.get('service.pay')?.repo?.id).toBe('repository.core');
		expect(byId.get('api.pay-create')?.partOf?.id).toBe('service.pay');
		// Services come before APIs, and APIs before the rest.
		expect(catalog(g)[0].type).toBe('service');
	});

	it('counts who owns what, and what has no owner filed', () => {
		expect(owners(g).map((o) => [o.owner.id, o.n])).toEqual([
			['team.core', 2],
			['person.sam', 1]
		]);
		// mail, the API, the datastore and both repositories; never a person or a team.
		expect(unowned(g)).toBe(5);
	});

	it('shows each record once in what was filed lately, newest first', () => {
		const rows = filedLately([{ id: 'a' }, { id: 'b' }, { id: 'a' }]);
		expect(rows.map((r) => [r.id, r.more])).toEqual([
			['a', 1],
			['b', 0]
		]);
	});
});

describe('the map', () => {
	it('draws a lane per repository, a call to an API to its service, and a datastore beside its user', () => {
		const m = knowledgeMap(g);
		expect(m.lanes.map((l) => l.label)).toEqual(['core', 'web', 'Elsewhere']);
		expect(m.edges).toContainEqual({ source: 'service.shop', target: 'service.pay', rel: 'calls' });
		const lane = (id: string) => m.lanes[m.nodes.find((n) => n.id === id)!.lane].label;
		expect(lane('datastore.pay-db')).toBe('core');
		expect(lane('service.mail')).toBe('Elsewhere');
		expect(neighbours(m, 'service.pay')).toMatchObject({
			reaches: [{ id: 'datastore.pay-db' }],
			reachedBy: [{ id: 'service.shop' }]
		});
	});

	it('cuts down to the busiest repositories for a small map', () => {
		const small = knowledgeMap(busiest(g, 1, 3));
		expect(small.lanes.map((l) => l.label)).toEqual(['core']);
		expect(small.nodes.map((n) => n.id).sort()).toEqual(['datastore.pay-db', 'service.pay']);
	});
});
