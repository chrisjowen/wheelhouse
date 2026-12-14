// The pieces behind teams (docs/teams.md): reading Docket documents into a record with evidence,
// invite addresses, who may do what, and the settings that turn Docket and the demo on.
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { paymentsRecord } from '../src/teams/demo.js';
import { SEED_ONTOLOGY } from '../src/teams/ontology.js';
import { readDocument, TeamRecord } from '../src/teams/record.js';
import { canInviteAs, canRemove, canSetRole, checkAddress, inviteLogin } from '../src/teams/teams.js';

const doc = (path: string, raw: string) => ({ path, raw, revision: 1, updatedAt: 1 });

describe('a team record', () => {
	it('reads a document’s resource, links and the evidence Docket stamped on them', () => {
		const r = readDocument(
			doc(
				'.docket/resources/service/a.md',
				`---
id: service.a
type: service
title: A
attributes:
  language: Go
links:
  - rel: calls
    target: service.b
    evidence:
      - source: codebase
        repository: a
        path: src/b.go
        lines: [3, 9]
        observedAt: 2026-11-01T10:00:00.000Z
        observedBy: firstmate (codex)
        principal: priya-nair
evidence:
  - source: person
    observedBy: dev-kapoor
    principal: dev-kapoor
---

Does A things.
`
			)
		)!;
		expect(r).toMatchObject({ id: 'service.a', type: 'service', title: 'A', attributes: { language: 'Go' }, body: 'Does A things.' });
		const e = r.links[0]!.evidence[0]!;
		expect(e).toMatchObject({ repository: 'a', path: 'src/b.go', lines: '3-9', observedBy: 'firstmate (codex)', principal: 'priya-nair' });
		expect(r.evidence[0]).toMatchObject({ observedBy: 'dev-kapoor' });
	});

	it('skips what is not a resource, and adds up two documents that declare one', () => {
		expect(readDocument(doc('x.md', 'no frontmatter'))).toBeUndefined();
		expect(readDocument(doc('x.md', '---\n: [\n---\n'))).toBeUndefined();
		expect(readDocument(doc('x.md', '---\ntitle: no id\n---\n'))).toBeUndefined();
		const record = new TeamRecord([
			doc('a.md', '---\nid: service.a\ntype: service\ntitle: A\nlinks:\n  - rel: calls\n    target: service.b\n---\n'),
			doc('a2.md', '---\nid: service.a\ntype: service\nattributes:\n  tier: critical\nlinks:\n  - rel: calls\n    target: service.b\n    evidence:\n      - source: runtime\n---\n'),
			doc('b.md', '---\nid: service.b\ntype: service\ntitle: B\n---\n')
		]);
		const a = record.get('service.a')!;
		expect(a.attributes.tier).toBe('critical');
		expect(a.links).toHaveLength(1);
		expect(a.links[0]!.evidence).toHaveLength(1);
		expect(record.into('service.b', 'calls').map((e) => e.from.id)).toEqual(['service.a']);
	});

	it('reads the demo record whole: every resource, and who filed what', () => {
		const record = new TeamRecord(paymentsRecord().map((d) => doc(d.path, d.raw)));
		expect(record.resources.size).toBe(paymentsRecord().length);
		expect(record.ofType('service').map((s) => s.title)).toContain('payments-api');
		expect(record.writers().map((w) => w.principal)).toEqual(expect.arrayContaining(['marcus-bell', 'priya-nair', 'tom-okafor']));
		expect(record.latest(3)).toHaveLength(3);
	});
});

describe('the seed ontology', () => {
	it('has the dev portal’s types and relationships', () => {
		const o = parse(SEED_ONTOLOGY);
		for (const t of ['service', 'repository', 'api', 'environment', 'deployment', 'person', 'team', 'doc', 'library', 'datastore']) expect(o.resourceTypes[t], t).toBeTruthy();
		for (const r of ['owned_by', 'lives_in', 'calls', 'depends_on', 'exposes', 'deploys', 'runs_in', 'documents']) expect(o.relationships[r], r).toBeTruthy();
		expect(o.resourceTypes.deployment.attributes.secrets.type).toBe('string[]');
	});
});

describe('invites and roles', () => {
	it('takes an email address or a GitHub login', () => {
		expect(checkAddress('Ann@Example.COM')).toBe('ann@example.com');
		expect(checkAddress('@octo-cat')).toBe('@octo-cat');
		expect(checkAddress('Octo-Cat')).toBe('@octo-cat');
		expect(checkAddress('not an address')).toHaveProperty('error');
		expect(checkAddress('')).toHaveProperty('error');
		expect(inviteLogin('@octo-cat')).toBe('octo-cat');
		expect(inviteLogin('ann@example.com')).toBeUndefined();
	});

	it('lets owners do everything, admins manage members, and members nothing', () => {
		expect(canInviteAs('owner', 'admin')).toBe(true);
		expect(canInviteAs('owner', 'owner')).toBe(false);
		expect(canInviteAs('admin', 'member')).toBe(true);
		expect(canInviteAs('admin', 'admin')).toBe(false);
		expect(canInviteAs('member', 'member')).toBe(false);
		expect(canRemove('owner', 'owner')).toBe(true);
		expect(canRemove('admin', 'member')).toBe(true);
		expect(canRemove('admin', 'admin')).toBe(false);
		expect(canRemove('member', 'member')).toBe(false);
		expect(canSetRole('owner')).toBe(true);
		expect(canSetRole('admin')).toBe(false);
	});
});

describe('settings', () => {
	const base = { WHC_PUBLIC_URL: 'http://cloud.localhost:8787' };
	it('reads Docket Cloud, all three settings or none', () => {
		expect(loadConfig(base).docket).toBeUndefined();
		expect(loadConfig({ ...base, WHC_DOCKET: 'local' }).docket).toBe('local');
		expect(loadConfig({ ...base, WHC_DOCKET_URL: 'https://docket.example', WHC_DOCKET_ORG: 'fleetyard', WHC_DOCKET_MASTER_KEY: 'dmk_x' }).docket).toEqual({ url: 'https://docket.example', org: 'fleetyard', masterKey: 'dmk_x' });
	});

	it('leaves Docket off, with the reason, when its settings are wrong, instead of refusing to start', () => {
		const wrong = (env: NodeJS.ProcessEnv) => {
			const config = loadConfig({ ...base, ...env });
			expect(config.docket).toBeUndefined();
			return config.docketError;
		};
		expect(wrong({ WHC_DOCKET_URL: 'https://docket.example' })).toMatch(/needs all of/);
		expect(wrong({ WHC_DOCKET_URL: 'http://docket.example', WHC_DOCKET_ORG: 'o', WHC_DOCKET_MASTER_KEY: 'k' })).toMatch(/must be https/);
		expect(wrong({ WHC_DOCKET_URL: 'http://docket.docket.svc.cluster.local', WHC_DOCKET_ORG: 'o', WHC_DOCKET_MASTER_KEY: 'k' })).toMatch(/must be https/);
		expect(wrong({ WHC_DOCKET_URL: 'https://docket.example', WHC_DOCKET_ORG: 'Not A Slug', WHC_DOCKET_MASTER_KEY: 'k' })).toMatch(/org slug/);
		expect(loadConfig({ ...base, WHC_DOCKET_URL: 'http://localhost:4100', WHC_DOCKET_ORG: 'o', WHC_DOCKET_MASTER_KEY: 'k' }).docketError).toBeUndefined();
		expect(() => loadConfig({ ...base, WHC_DOCKET: 'cloud' })).toThrow(/WHC_DOCKET must be/);
	});

	it('allows the demo on a local http preview only', () => {
		expect(loadConfig({ ...base, WHC_DOCKET: 'local', WHC_DEMO: '1' }).demo).toBe(true);
		expect(() => loadConfig({ WHC_PUBLIC_URL: 'https://gateway.example.net', WHC_DOCKET: 'local', WHC_DEMO: '1' })).toThrow(/local preview/);
		expect(() => loadConfig({ WHC_PUBLIC_URL: 'http://fleetyard.example', WHC_DOCKET: 'local', WHC_DEMO: '1' })).toThrow(/local preview/);
		expect(() => loadConfig({ ...base, WHC_DOCKET: 'local', WHC_DEMO: '1', DATABASE_URL: 'postgres://x' })).toThrow(/local preview/);
		expect(() => loadConfig({ ...base, WHC_DEMO: '1' })).toThrow(/WHC_DOCKET=local/);
	});
});
