// The ontology a team's Docket database is created with (docs/teams.md, "A Docket per team"): what a
// dev portal records. Crews file facts against it as they work, through Fleetyard (src/teams/facts.ts),
// which checks each against it before Docket does.
import crypto from 'node:crypto';
import { parse } from 'yaml';

/** Docket ontology YAML, sent to Docket Cloud's org admin API as `inline_yaml` when a team is made. */
export const SEED_ONTOLOGY = `# Gateway dev portal: the starter ontology every team's Docket begins with.
version: 1

resourceTypes:
  service:
    description: Independently deployable software a team runs.
    icon: server
    attributes:
      language: { type: string }
      lifecycle: { type: string, enum: [experimental, active, deprecated, retired] }
      tier: { type: string, enum: [critical, standard, internal] }
      auth: { type: string, description: 'How callers authenticate to it.' }
  repository:
    description: A source-code repository.
    icon: git-branch
    attributes:
      url: { type: string }
      defaultBranch: { type: string }
      language: { type: string }
      visibility: { type: string, enum: [public, internal, private] }
  api:
    description: An interface a service exposes, such as an HTTP route, a gRPC method or an event.
    icon: plug
    attributes:
      kind: { type: string, enum: [rest, grpc, graphql, event] }
      method: { type: string }
      path: { type: string }
      auth: { type: string }
  environment:
    description: A durable place software runs, such as staging or production.
    icon: globe
    attributes:
      environmentType: { type: string, enum: [development, staging, production] }
      region: { type: string }
      cluster: { type: string }
  deployment:
    description: A service running in one environment.
    icon: rocket
    attributes:
      host: { type: string }
      namespace: { type: string }
      replicas: { type: number }
      apiDocs: { type: string, description: 'The API docs (such as Swagger) for this environment.' }
      dashboard: { type: string }
      logs: { type: string }
      traces: { type: string, description: 'Where its traces (APM) are.' }
      alerts: { type: string, description: 'Where its alerts or monitors are.' }
      envVars: { type: 'string[]', description: 'Environment variable names only, never values.' }
      secrets: { type: 'string[]', description: 'Secret names only, never values.' }
  pipeline:
    description: A build or delivery pipeline, such as a CI workflow that tests, builds or ships a service.
    icon: wrench
    attributes:
      provider: { type: string, description: 'What runs it, such as GitHub Actions.' }
      file: { type: string, description: 'Where it is defined, such as .github/workflows/deploy.yml.' }
      trigger: { type: string, description: 'What starts it, such as a push to main.' }
      url: { type: string, description: 'Where its runs are.' }
      status: { type: string, enum: [passing, failing], description: 'How its last run went, when a crew looked.' }
  flow:
    description: A path through the system as built, such as a request or an event end to end, traced by a crew.
    icon: workflow
    attributes:
      trigger: { type: string, description: 'What starts it.' }
      steps: { type: 'string[]', description: 'Each step in order, such as "checkout-service → payments-api: POST /v2/refunds".' }
  library:
    description: Reusable code other software imports.
    icon: package
    attributes:
      language: { type: string }
      package: { type: string }
  datastore:
    description: A database, queue or bucket a service reads or writes.
    icon: database
    attributes:
      engine: { type: string }
  team:
    description: A group of people who own things.
    icon: users
    attributes:
      channel: { type: string }
  person:
    description: Someone who owns, builds or runs things.
    icon: user
    attributes:
      github: { type: string }
      role: { type: string }
  doc:
    description: A document, runbook, dashboard or reference link.
    icon: file-text
    attributes:
      url: { type: string }
      kind: { type: string, enum: [runbook, design, architecture, reference, api-docs, dashboard, onboarding] }
  faq:
    description: A question someone in the fleet asked, titled by the question, with the answer it saved as its body.
    icon: message-square

relationships:
  owned_by:
    description: Who is responsible for it.
    from: [service, repository, api, library, datastore, doc, pipeline, flow]
    to: [team, person]
  member_of:
    from: [person]
    to: [team]
  lives_in:
    description: Where its code is.
    from: [service, library, pipeline]
    to: [repository]
  calls:
    description: Calls the target at runtime.
    from: [service]
    to: [service, api]
  depends_on:
    description: Needs the target to build or run.
    from: [service, library]
    to: [service, library, datastore]
  exposes:
    from: [service]
    to: [api]
  deploys:
    from: [deployment]
    to: [service]
  builds:
    description: The pipeline tests, builds or ships the target.
    from: [pipeline]
    to: [service, library]
  involves:
    description: The flow passes through the target.
    from: [flow]
    to: [service, api, datastore]
  runs_in:
    from: [deployment]
    to: [environment]
  documents:
    from: [doc]
    to: [service, repository, api, library, datastore, environment, team, flow]
  for_environment:
    from: [doc]
    to: [environment]

sources:
  person:
    kind: identity
    description: Stated or confirmed by a person.
  codebase:
    kind: system
    description: Source code, read by a crew or a person.
    identifiedBy: [repository]
    locator:
      repository: { required: true }
      path: { required: true }
  manifest:
    kind: content
    description: A dependency, build or deployment manifest.
    locator:
      path: { required: true }
  runtime:
    kind: system
    description: A running system, such as a cluster or a dashboard.
  docs:
    kind: content
    description: A written document.

trust:
  unevidenced: 0.4
  fallback: 0.4
  cap: 0.99
  bands: { established: 0.8, probable: 0.5 }
  policies:
    - name: Said by a person
      when: { source: person }
      score: 0.85
    - name: Read in the code
      when: { source: codebase }
      score: 0.7
    - name: Read in a manifest
      when: { source: manifest }
      score: 0.85
    - name: Seen running
      when: { source: runtime }
      score: 0.85
    - name: Written in a document
      when: { source: docs }
      score: 0.5
`;

/** How the portal names each type, singular and plural. */
export const TYPE_NAMES: Record<string, [string, string]> = {
	service: ['Service', 'Services'],
	repository: ['Repository', 'Repositories'],
	api: ['API', 'APIs'],
	environment: ['Environment', 'Environments'],
	deployment: ['Deployment', 'Deployments'],
	pipeline: ['Pipeline', 'Pipelines'],
	flow: ['Flow', 'Flows'],
	library: ['Library', 'Libraries'],
	datastore: ['Datastore', 'Datastores'],
	team: ['Team', 'Teams'],
	person: ['Person', 'People'],
	doc: ['Doc', 'Docs'],
	faq: ['FAQ', 'FAQs']
};

export const typeName = (type: string, plural = false) => TYPE_NAMES[type]?.[plural ? 1 : 0] ?? type;

/** The seed ontology's types, relationships and sources, as the push path checks facts against them. */
export interface Ontology {
	resourceTypes: Record<string, { attributes?: Record<string, { type: string; enum?: string[] }> }>;
	relationships: Record<string, { from: string[]; to: string[] }>;
	sources: Record<string, { locator?: Record<string, { required?: boolean }> }>;
}

export const ONTOLOGY = parse(SEED_ONTOLOGY) as Ontology;

/** Which version of the seed a team's database was last given: a team made with an older one is given this one before its crews file. */
export const ONTOLOGY_VERSION = crypto.createHash('sha256').update(SEED_ONTOLOGY).digest('base64url').slice(0, 16);

/** How big an ontology a team may propose or publish over its MCP endpoint. */
export const MAX_ONTOLOGY_BYTES = 64 * 1024;

/**
 * A team's own ontology YAML, as a crew proposes it: the ontology it holds, or why it can't be one.
 * Docket checks it again, and more strictly, when it is published (a breaking or narrowing change, say).
 */
export function readOntology(yaml: unknown): Ontology | { problem: string } {
	if (typeof yaml !== 'string' || !yaml.trim()) return { problem: 'Give the whole ontology as yaml.' };
	if (Buffer.byteLength(yaml, 'utf8') > MAX_ONTOLOGY_BYTES) return { problem: `An ontology is at most ${MAX_ONTOLOGY_BYTES / 1024} KB.` };
	let o: unknown;
	try {
		o = parse(yaml);
	} catch {
		return { problem: 'The yaml does not parse.' };
	}
	const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
	if (!isMap(o) || !isMap(o.resourceTypes) || !Object.keys(o.resourceTypes).length) return { problem: 'An ontology needs resourceTypes.' };
	for (const [name, t] of Object.entries(o.resourceTypes)) {
		if (!isMap(t) || (t.attributes !== undefined && !isMap(t.attributes))) return { problem: `resourceTypes.${name.slice(0, 40)} is a map, with attributes a map.` };
		for (const [k, a] of Object.entries(t.attributes ?? {})) if (!isMap(a) || typeof a.type !== 'string') return { problem: `resourceTypes.${name.slice(0, 40)}.attributes.${k.slice(0, 40)} needs a type.` };
	}
	if (o.relationships !== undefined && !isMap(o.relationships)) return { problem: 'relationships is a map.' };
	const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
	for (const [name, r] of Object.entries(o.relationships ?? {})) if (!isMap(r) || !strings(r.from) || !strings(r.to)) return { problem: `relationships.${name.slice(0, 40)} needs from and to lists.` };
	if (o.sources !== undefined && !isMap(o.sources)) return { problem: 'sources is a map.' };
	for (const [name, src] of Object.entries(o.sources ?? {})) if (!isMap(src) || (src.locator !== undefined && !isMap(src.locator))) return { problem: `sources.${name.slice(0, 40)} is a map, with locator a map.` };
	return { resourceTypes: o.resourceTypes, relationships: o.relationships ?? {}, sources: o.sources ?? {} } as Ontology;
}

/** The version a team's database reads as once it has published an ontology of its own. */
export const customVersion = (yaml: string) => `custom:${crypto.createHash('sha256').update(yaml).digest('base64url').slice(0, 16)}`;

/** The ontology a team's facts are checked against: the one it published, or the seed. */
export function ontologyOf(team: { docket_ontology_yaml?: string | null }): Ontology {
	if (!team.docket_ontology_yaml) return ONTOLOGY;
	const o = readOntology(team.docket_ontology_yaml);
	return 'problem' in o ? ONTOLOGY : o;
}
