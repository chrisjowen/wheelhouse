// What a crew may file (src/teams/facts.ts): facts the team's ontology accepts, evidence on every
// resource and link, names and never values for secrets and environment variables, and no say over
// who filed it. Then the stamp Fleetyard puts on what it relays, and when the portal believes it.
import { describe, expect, it } from 'vitest';
import { checkFacts, checkWriter, isName, looksSecret, readRelayStamp, relayStamp, rememberArgs } from '../src/teams/facts.js';

const code = { source: 'codebase', repository: 'payments-api', path: 'src/routes/refunds.ts', lines: '12-58', commit: '9f3c2ab', observedAt: '2026-11-20' };
const pipeline = (extra: Record<string, unknown> = {}) => ({
	id: 'pipeline.payments-api-ci',
	type: 'pipeline',
	title: 'payments-api CI',
	attributes: { provider: 'GitHub Actions', status: 'passing' },
	links: [{ rel: 'builds', target: 'service.payments-api', evidence: [code] }],
	evidence: [code],
	...extra
});
const problems = (facts: unknown) => {
	const r = checkFacts(facts);
	return 'problems' in r ? r.problems : [];
};

describe('checking facts', () => {
	it('takes a fact the seed ontology accepts, with evidence on it and on each link', () => {
		const r = checkFacts([pipeline()]);
		expect(r).toEqual({ facts: [pipeline()] });
	});

	it('refuses types, attributes, relationships and targets the ontology does not have', () => {
		expect(problems([pipeline({ type: 'spaceship', id: 'spaceship.x' })])[0]!.field).toBe('type');
		expect(problems([pipeline({ attributes: { colour: 'blue' } })])[0]!.field).toBe('attributes.colour');
		expect(problems([pipeline({ attributes: { status: 'flaky' } })])[0]!.message).toMatch(/One of passing, failing/);
		expect(problems([pipeline({ links: [{ rel: 'calls', target: 'service.payments-api', evidence: [code] }] })])[0]!.message).toMatch(/can't be calls/);
		expect(problems([pipeline({ links: [{ rel: 'builds', target: 'person.marcus', evidence: [code] }] })])[0]!.field).toBe('links[0].target');
		expect(problems([pipeline({ id: 'service.payments-api-ci' })])[0]!.field).toBe('id');
	});

	it('needs evidence on every fact and every link, and the locator its source requires', () => {
		expect(problems([pipeline({ evidence: [] })]).map((p) => p.field)).toContain('evidence');
		expect(problems([pipeline({ links: [{ rel: 'builds', target: 'service.payments-api' }] })]).map((p) => p.field)).toContain('links[0].evidence');
		expect(problems([pipeline({ evidence: [{ source: 'codebase', repository: 'payments-api' }] })]).map((p) => p.field)).toContain('evidence[0].path');
		expect(problems([pipeline({ evidence: [{ source: 'rumour' }] })]).map((p) => p.field)).toContain('evidence[0].source');
		expect(problems([pipeline({ evidence: [{ ...code, commit: 'not-a-sha' }] })]).map((p) => p.field)).toContain('evidence[0].commit');
		expect(problems([pipeline({ evidence: [{ ...code, observedAt: '2999-01-01' }] })]).map((p) => p.field)).toContain('evidence[0].observedAt');
	});

	it('leaves who filed it to Fleetyard: a crew cannot claim an observer, a principal or a teller', () => {
		for (const k of ['observedBy', 'principal', 'reportedBy']) {
			const p = problems([pipeline({ evidence: [{ ...code, [k]: 'someone-else' }] })]);
			expect(p[0]!.field).toBe(`evidence[0].${k}`);
			expect(p[0]!.message).toContain('Fleetyard records who filed it');
		}
	});

	it('takes secret and environment variable names, and refuses anything that is a value', () => {
		const deployment = (envVars: string[], secrets: string[] = []) => ({
			id: 'deployment.payments-api-production',
			type: 'deployment',
			title: 'payments-api in production',
			attributes: { envVars, secrets },
			evidence: [{ source: 'manifest', path: 'deploy/helm/values-production.yaml' }]
		});
		expect(problems([deployment(['DATABASE_URL', 'LOG_LEVEL'], ['payments-db-credentials', 'ledger/client.cert'])])).toEqual([]);
		for (const bad of ['DATABASE_URL=postgres://u:p@db/x', 'LOG_LEVEL debug', 'ghp_0123456789abcdefghijABCDEFGHIJ0123', 'AKIAABCDEFGHIJKLMNOP', 'x9Fq2Lr8Zt0Wb7Yc3Vn6Md1Ks', '-----BEGIN PRIVATE KEY-----']) {
			const p = problems([deployment(['DATABASE_URL', bad])]);
			expect(p[0]?.field, bad).toBe('attributes.envVars');
			expect(p[0]!.message).toMatch(/Names only, never values/);
			expect(JSON.stringify(p)).not.toContain(bad);
		}
		expect(problems([deployment([], ['sk_live_0123456789abcdefABCDEF'])])[0]!.field).toBe('attributes.secrets');
	});

	it('refuses a credential anywhere else in a fact, too', () => {
		expect(problems([pipeline({ attributes: { url: 'https://deploy:hunter2@ci.larkspur.test/runs' } })])[0]!.field).toBe('attributes.url');
		expect(problems([pipeline({ body: 'The token is xoxb-1234567890-abcdefghij.' })])[0]!.field).toBe('body');
		expect(problems([pipeline({ evidence: [{ ...code, note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwcml5YSJ9.c2lnbmF0dXJlLXZhbHVl' }] })])[0]!.field).toBe('evidence[0].note');
	});

	it('holds a push to its size', () => {
		expect(problems([])[0]!.message).toMatch(/at least one/);
		expect(problems(Array.from({ length: 51 }, () => pipeline()))[0]!.message).toMatch(/at most 50/);
		expect(problems('facts')[0]!.field).toBe('facts');
	});

	it('names names and values apart', () => {
		for (const n of ['DATABASE_URL', 'payments-db-credentials', 'ledger.client.cert', '_INTERNAL', 'a/b']) expect(isName(n), n).toBe(true);
		for (const v of ['A=B', 'two words', '9STARTS_WITH_DIGIT', 'x9Fq2Lr8Zt0Wb7Yc3Vn6Md1Ks']) expect(isName(v), v).toBe(false);
		expect(looksSecret('mentions a token but holds none')).toBe(false);
	});

	it('takes a crew name as its writer, capped so the relay stamp always fits Docket\'s 100-char observedBy', () => {
		expect(checkWriter(' firstmate (claude-code) ')).toBe('firstmate (claude-code)');
		expect(checkWriter('')).toBeUndefined();
		expect(checkWriter('x'.repeat(80))).toBeUndefined();
		expect(checkWriter('crew\nwith a newline')).toBeUndefined();
		expect(checkWriter('x'.repeat(56))).toBe('x'.repeat(56));
		expect(checkWriter('x'.repeat(57))).toBeUndefined();
	});
});

describe('who filed it', () => {
	it('stamps every observation of a relayed fact with the person and the crew', () => {
		const checked = checkFacts([pipeline()]);
		if (!('facts' in checked)) throw new Error('refused');
		const args = rememberArgs(checked.facts[0]!, relayStamp('priya-nair', 'firstmate (codex)')) as { evidence: { observedBy: string }[]; links: { evidence: { observedBy: string }[] }[] };
		expect(args.evidence[0]!.observedBy).toBe('fy:@priya-nair:firstmate (codex)');
		expect(args.links[0]!.evidence[0]!.observedBy).toBe('fy:@priya-nair:firstmate (codex)');
	});

	it('believes the stamp only on a write Docket says came with an org admin write key', () => {
		const stamp = relayStamp('priya-nair', 'firstmate (codex)');
		expect(readRelayStamp('org-admin/7f3a/write (token 1a2b3c4d…)', stamp)).toEqual({ person: 'priya-nair', writer: 'firstmate (codex)' });
		// Anyone else writing straight into Docket can put words in reportedBy; the portal shows it as told, not as filed.
		expect(readRelayStamp('marcus-bell (token 99aa88bb…)', stamp)).toBeUndefined();
		expect(readRelayStamp('org-admin/7f3a/read (token 1a2b3c4d…)', stamp)).toBeUndefined();
		expect(readRelayStamp('org-admin/7f3a/write (token 1a2b3c4d…)', 'priya-nair')).toBeUndefined();
	});

	it('never loses characters for a near-max-length GitHub login and writer', () => {
		const person = 'a'.repeat(39);
		const writer = 'b'.repeat(56);
		const stamp = relayStamp(person, writer);
		expect(stamp.length).toBeLessThanOrEqual(100);
		expect(readRelayStamp('org-admin/7f3a/write (token 1a2b3c4d…)', stamp)).toEqual({ person, writer });
	});
});
