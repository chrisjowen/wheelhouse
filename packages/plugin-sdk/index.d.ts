/**
 * The Wheelhouse plugin contract, version 1, as a plugin sees it. Wheelhouse's
 * own definitions are in src/lib/server/plugins/types.ts and
 * src/lib/plugins/types.ts; a test there checks these stay compatible.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

export declare const PLUGIN_API_VERSION: 1;
export declare const SLOTS: readonly Slot[];

export type Slot =
	| 'project.tab'
	| 'harbour.card'
	| 'task.section'
	| 'step.evidence'
	| 'bridge.card'
	| 'home.card'
	| 'header.indicator'
	| 'nav.page'
	| 'nav.section'
	| 'preview.action';

/** What a provider's call is about: the whole fleet, one project, or one task. */
export type Scope = 'fleet' | 'project' | 'task';

export type Tone = 'ok' | 'warn' | 'fail' | 'pending' | 'unknown';

export type Block =
	| { block: 'text.v1'; text: string; muted?: boolean }
	| { block: 'kv.v1'; items: { key: string; value: string; href?: string }[] }
	| { block: 'table.v1'; columns: string[]; rows: (string | { text: string; href: string })[][] }
	| { block: 'links.v1'; links: { label: string; href: string; note?: string }[] }
	| { block: 'image.v1'; src: string; alt: string; href?: string }
	| { block: 'status.v1'; tone: Tone; label: string; detail?: string }
	| {
			block: 'graph.v1';
			nodes: { id: string; label: string; kind?: string }[];
			edges: { from: string; to: string; label?: string }[];
	  };

/** A Bridge card: shown under a Firstmate reply that contains one of its URLs exactly. */
export interface BridgeCard {
	key: string;
	title: string;
	mentions: string[];
	blocks: Block[];
}

export type Available<T> =
	| { available: true; value: T; source: string; observedAt: string | null }
	| { available: false; reason: string };

/** A project in Firstmate's fleet. */
export interface Project {
	id: string;
	name: string;
	description: string | null;
	/** The project's clone, when Firstmate recorded one. */
	path: string | null;
}

/** A task in the fleet: the fields plugins can rely on (Wheelhouse passes more). */
export interface Task {
	id: string;
	title: string;
	shortTitle: string;
	projectId: string;
	kind: string | null;
	status: string;
	statusLabel: string;
	branch: string | null;
	pr: { url: string; number: number | null } | null;
	preview: { url: string; reportedAt: string } | null;
	since: string | null;
	completedOn: string | null;
	mergedAt: string | null;
}

/** Where a provider reads and runs: the project clone, the task worktree, or the Firstmate home. */
export type Root = 'project' | 'task' | 'home';

export interface ExecRequest {
	argv: string[];
	cwd: Root;
	/** For `cwd: 'project'` outside a project scope: which of `ctx.projects` to run in. */
	project?: string;
	timeoutMs: number;
	/** Output beyond this fails the call. Capped at 8 MiB. */
	maxBytes: number;
}

export type ExecResult =
	{ ok: true; stdout: string } | { ok: false; reason: string; stdout: string; stderr: string };

/**
 * A task's crew, folded (`wheelhouse-crew-structure.v1`): each agent (the
 * worker is `main`), its steps and the skills it used, by step or outside one.
 * Only the fields plugins read most are described; the rest are as
 * Wheelhouse's docs/crew-structure.md says.
 */
export interface CrewReport {
	schema: string;
	fold: {
		agents: {
			id: string;
			name: string;
			parent: string | null;
			type: string | null;
			steps: { id: string; title: string | null; skills: CrewSkillUse[] }[];
			skills: CrewSkillUse[];
		}[];
	};
	live: boolean;
}

/** A skill an agent used: invoked (a Skill call), or read from its SKILL.md. */
export interface CrewSkillUse {
	skill: string;
	via: 'invoked' | 'read';
	at: number;
}

/** What a provider reads through. There is no way to write, message Firstmate or control workers. */
export interface ProviderContext {
	project: Project | null;
	task: Task | null;
	projects: Project[];
	tasks: Task[];
	exec(c: ExecRequest): Promise<ExecResult>;
	readFile(
		rel: string,
		o: { root: Root; maxBytes: number; project?: string }
	): Promise<string | null>;
	listDir(rel: string, o: { root: Root; project?: string }): Promise<string[] | null>;
	changedFiles(taskId: string): Promise<string[] | null>;
	/**
	 * How one of `tasks` worked inside it: the worker and the helpers it brought
	 * in, their steps and the skills each used, folded from the worker's
	 * transcripts (`wheelhouse-crew-structure.v1`; Wheelhouse's
	 * docs/crew-structure.md has the shape). Null when the task is not one of
	 * `tasks`, or Wheelhouse cannot read crews.
	 */
	crewStructure(
		taskId: string
	): Promise<
		| { available: true; value: CrewReport; source: string; observedAt: string | null }
		| { available: false; reason: string }
		| null
	>;
	/** The plugin's `settings` from the captain's plugins file. */
	settings: Record<string, unknown>;
	/**
	 * The http(s) addresses on 127.0.0.1 or localhost Wheelhouse has shown since
	 * it started: task previews and status, decision cards, Firstmate's replies.
	 */
	loopbackAddresses(): Promise<string[]>;
	/** Wheelhouse's own ports: its server and its MCP app sandboxes. */
	reservedPorts(): number[];
	/**
	 * Where the hosted dev environment Wheelhouse runs in (a configured preview
	 * URL pattern, Gitpod or GitHub Codespaces) serves the ports on this
	 * computer, as Wheelhouse's pages open them; null outside one.
	 */
	hostedPreviews(): HostedPreviews | null;
	/**
	 * With `"capabilities": ["cloud"]` in the manifest (absent otherwise): the
	 * captain's Fleetyard account through this Mac's pairing. Reads only.
	 */
	cloud?: CloudHost;
	signal: AbortSignal;
}

/**
 * The `cloud` capability: `fleets` is one request of the gateway's fleets API
 * (`GATEWAY/v1/fleets…`, wheelhouse-cloud docs/protocol.md §6.14), signed with
 * this Mac's device key, which the plugin never sees. A provider may only read
 * (`GET`); a change (`POST`) is refused, since only the captain's own browser
 * session may make one.
 */
export interface CloudHost {
	fleets(method: 'GET' | 'POST', path: string, body?: unknown): Promise<CloudAnswer>;
}

/** The gateway's answer, as it came, or why there is none. */
export type CloudAnswer =
	| { ok: true; status: number; value: unknown }
	| { ok: false; status: number; code: string | null; message: string; manage: string | null };

/** Where a hosted dev environment serves the ports on Wheelhouse's computer. */
export interface HostedPreviews {
	/**
	 * An http(s) URL with `{port}` once in its host or path, such as
	 * `https://{port}-abc.ws-eu45.gitpod.io`, or a path such as `/_p/{port}`,
	 * on the origin of the Wheelhouse page that opens it.
	 */
	pattern: string;
	/**
	 * `configured` (WHEELHOUSE_PREVIEW_URL or --preview-url), `proxy`
	 * (`/_p/{port}`, Wheelhouse's own preview proxy, WHEELHOUSE_PREVIEW_PROXY=on),
	 * `gitpod` or `codespaces`.
	 */
	source: 'configured' | 'proxy' | 'gitpod' | 'codespaces';
	/** Ports Wheelhouse leaves as they are: its own. */
	reserved: number[];
}

export interface Provider {
	id: string;
	scope: Scope;
	ttlMs: number;
	/** Per call; defaults to 3 s and is capped at 10 s. */
	timeoutMs?: number;
	fetch(ctx: ProviderContext): Promise<Available<unknown>>;
}

/**
 * How an installed plugin's contribution is drawn: Wheelhouse's blocks, the
 * custom element of this tag (`<plugin id>-<name>`) its UI bundle defines, or
 * an MCP app: the UI of `tool` on one of the plugin's `mcpServers`, called with
 * the provider's value (a JSON object) as its arguments and drawn in a
 * sandboxed frame.
 */
export type Render =
	{ blocks: true } | { element: string } | { app: { server: string; tool: string } };

export interface Contribution {
	slot: Slot;
	id: string;
	title: string;
	provider: string;
	when?: 'always' | 'provider-available';
	placement?: { order?: number; step?: string };
	/** A project.tab that opens one pull request: the query its address takes, `{url}` for the PR's (`?pr={url}`). */
	opensPullRequest?: string;
	render: Render;
	badge?(value: unknown): number | null;
}

export interface ServiceSpec {
	url: string;
	health: string;
	identity?: { url: string; path: string[]; value?: string };
	argv: string[];
	cwd: string;
	env?: Record<string, string>;
	binds: 'loopback' | 'all';
	setup?: { label: string; argv: string[]; cwd?: string; timeoutMs: number }[];
	readyTimeoutMs?: number;
}

export interface ServiceContext extends ProviderContext {
	servicePort(preferred: number, avoid?: number[]): Promise<number>;
}

export type ServiceResolution =
	| { available: true; spec: ServiceSpec; hint?: string | null; note?: string | null }
	| { available: false; reason: string; hint?: string | null };

export interface PluginService {
	id: string;
	title: string;
	scope: 'fleet' | 'project';
	resolve(ctx: ServiceContext): Promise<ServiceResolution>;
}

/**
 * An MCP server whose apps the plugin draws: Streamable HTTP at `path` (such
 * as `/mcp`) on the address of the plugin's companion `service`.
 */
export interface PluginMcpServer {
	id: string;
	title: string;
	service: string;
	path: string;
}

/** What a host route's handlers get beside the request. */
export interface HostRouteContext {
	/** The Host as the browser sent it, lower-case, with Wheelhouse's port. */
	host: string;
	/** That host's own origin: `http://<host>`. */
	origin: string;
	/** The port the host name carries in place of `{port}`. */
	port: number;
	settings: Record<string, unknown>;
	loopbackAddresses(): Promise<string[]>;
	/** Wheelhouse's own ports, the request's own included. */
	reservedPorts(): number[];
	/** As a provider's: where a hosted dev environment serves the ports on this computer. */
	hostedPreviews(): HostedPreviews | null;
}

/**
 * Requests for a `*.localhost` host template the manifest's `hostRoutes`
 * declares (such as `{port}.localhost`), handed over while the plugin is on.
 * Wheelhouse has already refused, for it, any change or WebSocket from
 * another origin. The handler answers the request in full.
 */
export interface HostRoute {
	id: string;
	/** The manifest's host template; if repeated here it must agree. */
	host?: string;
	request(req: IncomingMessage, res: ServerResponse, ctx: HostRouteContext): void | Promise<void>;
	/** WebSocket upgrades; without it they are refused. */
	upgrade?(
		req: IncomingMessage,
		socket: Duplex,
		head: Buffer,
		ctx: HostRouteContext
	): void | Promise<void>;
}

/**
 * What a plugin's server entry default-exports. Its id, version, contract and
 * enablement, its host routes' hosts and its address rewrites come from the
 * manifest; if it repeats them they must agree.
 */
export interface WheelhousePlugin {
	id?: string;
	version?: string;
	apiVersion?: number;
	providers: Provider[];
	contributions: Contribution[];
	services?: PluginService[];
	mcpServers?: PluginMcpServer[];
	hostRoutes?: HostRoute[];
}

/** The slot entry an element receives as its `entry` property. */
export interface SlotEntry {
	key: string;
	slot: Slot;
	pluginId: string;
	contributionId: string;
	title: string;
	projectId: string | null;
	/** The task a task slot's entry is about. */
	taskId?: string | null;
}

/** A companion service as the page sees it (`GET /api/services`). */
export interface ServiceView {
	schema: 'wheelhouse-service.v1';
	plugin: string;
	service: string;
	project: string | null;
	title: string;
	/** `occupied`: something else answers at its address, so Wheelhouse does not start it there. */
	state: 'running' | 'stopped' | 'starting' | 'failed' | 'occupied' | 'unavailable';
	url: string | null;
	/** Why it is unavailable, failed or cannot be started, in plain words. */
	reason: string | null;
	/** The end of the launch log, after a failed start. */
	log?: string;
	/** Whether Wheelhouse can start it (show a Launch button). */
	launchable: boolean;
	/** A command to start it by hand, when the plugin knows one. */
	hint: string | null;
}

/**
 * What Wheelhouse lets a plugin's element do: read and start the plugin's own
 * companion services, for the entry's project unless `project` names another.
 * The page supplies the session token, so the element need not handle it; this
 * does not hide the token, since the element runs with the page's permissions.
 */
export interface PluginHost {
	readonly pluginId: string;
	/** Whether the service is up; null when the plugin declares no such service there. */
	service(service: string, o?: { project?: string | null }): Promise<ServiceView | null>;
	/**
	 * Start the service and, once it answers, open `open` (or its own address)
	 * in a new tab. Call it from a click handler only.
	 */
	launch(
		service: string,
		o?: { project?: string | null; open?: string | null }
	): Promise<ServiceView | null>;
	/**
	 * Send Firstmate one feedback list about a task, as a list from the Preview
	 * tab goes, attributed to this plugin. Needs `"capabilities": ["feedback"]`
	 * in the manifest, and must be called from the captain's click (before
	 * anything else awaits); otherwise it is refused, with the reason.
	 */
	sendFeedback(list: FeedbackList): Promise<FeedbackResult>;
	/**
	 * Have Wheelhouse's preview helper tidy a feedback list into points (one
	 * change each, with where it points and the items, numbered from 1, it came
	 * from), for the captain to edit and pick before `sendFeedback` sends them.
	 * It sends nothing. The same capability and click as `sendFeedback`;
	 * refused, with the reason, otherwise or when the helper cannot answer
	 * (Claude Code not installed, say), so keep sending the list as it is possible.
	 */
	summariseFeedback(list: FeedbackList): Promise<SummaryResult>;
	/**
	 * Save some of this plugin's own settings, the ones its manifest declares,
	 * as its page in Settings → Plugins saves them: answers by key, as typed in
	 * that form (a list with commas between its items; empty to clear). Its
	 * providers then read afresh with them. Must be called from the captain's
	 * click; refused, with the reason, otherwise or when an answer is not one
	 * the setting takes.
	 */
	saveSettings(answers: Record<string, string>): Promise<SettingsResult>;
}

/** Whether the plugins file took the settings, or why not. */
export type SettingsResult = { ok: true } | { ok: false; error: string };

/** A list tidied by `host.summariseFeedback`, or why it was not. */
export type SummaryResult =
	| { ok: true; points: { text: string; points: string | null; from: number[] }[] }
	| { ok: false; error: string };

/** A feedback list for `host.sendFeedback`. */
export interface FeedbackList {
	/** The task it is about; the entry's own task (in a task slot) when left out. */
	task?: string | null;
	/** What the list is about, in a few words (e.g. "data/x/plan.md: Request changes"). */
	subject?: string | null;
	/**
	 * One change per line (at most 30, 500 characters each), with what it points at (200).
	 * The whole message is also limited to Firstmate's note size (16 KiB); a longer
	 * list is refused, with the reason.
	 */
	items: { text: string; points?: string | null }[];
}

/** Whether Firstmate's inbox took the list (`pending`: still being confirmed), or why not. */
export type FeedbackResult = { ok: true; pending: boolean } | { ok: false; error: string };

/**
 * The preview a preview.action element acts on: the address the captain sees
 * (on this computer), the task that reported it when one did, and whether it
 * is a review board.
 */
export interface PreviewContext {
	url: string;
	taskId: string | null;
	title: string | null;
	projectId: string | null;
	board: boolean;
	/**
	 * Set when this plugin is the captain's review surface (its manifest's
	 * `"provides": [{ "role": "review.surface" }]`, chosen in Settings →
	 * Plugins): Wheelhouse's preview helper is hidden and this element is the
	 * primary button on the preview, so draw it as the main thing to do.
	 */
	primary?: boolean;
}

/**
 * A plugin's custom element: Wheelhouse sets `host` (before the others),
 * `entry` and `data` (the provider's value); a preview.action element also
 * gets `preview`, before `entry` and `data`.
 */
export interface PluginElement<T = unknown> extends HTMLElement {
	data: T;
	entry: SlotEntry;
	host: PluginHost;
	preview?: PreviewContext;
}

export declare function definePlugin<P extends WheelhousePlugin>(plugin: P): P;
export declare function available<T>(
	value: T,
	source: string,
	observedAt?: string | null
): { available: true; value: T; source: string; observedAt: string | null };
export declare function unavailable(reason: string): { available: false; reason: string };
export declare function text(text: string, o?: { muted?: boolean }): Block;
export declare function kv(items: { key: string; value: string; href?: string }[]): Block;
export declare function table(
	columns: string[],
	rows: (string | { text: string; href: string })[][]
): Block;
export declare function links(links: { label: string; href: string; note?: string }[]): Block;
export declare function image(src: string, alt: string, href?: string): Block;
export declare function status(tone: Tone, label: string, detail?: string): Block;
export declare function graph(
	nodes: { id: string; label: string; kind?: string }[],
	edges: { from: string; to: string; label?: string }[]
): Block;
