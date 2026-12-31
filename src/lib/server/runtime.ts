import { EventsService } from './events/service';
import { EventsConnection } from './firstmate/events';
import { featureSettings } from './features';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { version } from '../../../package.json';
import { createScriptAdapter, type FirstmateAdapter } from './firstmate/adapter';
import { MatePeeks } from './firstmate/matepeek';
import { MateLinks } from './firstmate/matelink';
import { MateTasks, parseMateTaskId } from './firstmate/matetasks';
import { PreviewForwards } from './firstmate/forwards';
import { RemoteGit } from './firstmate/remotegit';
import { scriptEnv } from './firstmate/scriptenv';
import { PreviewProxy, proxiedFraming } from './previewproxy';
import { previewProber } from './preview';
import { loopbackPreview } from '../preview';
import { detectHosted, type HostedPreviews, type HostedView } from '../hosted';
import { crewTmux } from './firstmate/crew';
import { EvidenceReader } from './firstmate/evidence';
import { killAllRunning, runBounded } from './firstmate/exec';
import {
	checkCompatibility,
	MESSAGING_PURPOSE,
	resolveInstall,
	type Compatibility,
	type FirstmateInstall,
	type InstallSource
} from './firstmate/install';
import { savedPiProvider } from './setup/agents';
import { readRemembered } from './setup/remembered';
import { materialSync, serverMaterial } from './material/server';
import { materialView, setGroup } from './material/settings';
import type { MaterialGroup, MaterialView } from '../material';
import type { MaterialSync } from './material/sync';
import { isSetupTerminalUrl, setupTerminals } from './setup/terminal';
import { keepCleanedDays, LedgerReader } from './firstmate/ledger';
import { ProviderSwitcher } from './firstmate/provider-switching';
import { parseProjectsRegistry, UNASSIGNED } from './firstmate/model';
import { Collector, UNSYNCED_MATERIAL } from './collector/collector';
import { ShipsBell } from './bell/bell';
import { InsightsService } from './insights/service';
import { quotaKeys } from './insights/quota-keys';
import { InboxService } from './inbox/service';
import { AnsweredLog, answeredFileFor } from './inbox/answered';
import { FollowingLog, followingFileFor } from './inbox/following';
import { ReactionStore, reactionsFileFor } from './firstmate/reactions';
import { ClearedStore, clearedFileFor } from './firstmate/cleared';
import { SpecStore, specsFileFor } from './firstmate/specs';
import {
	IssueWatcher,
	WATCH_PLUGIN,
	WATCH_PROVIDER,
	watchFileFor,
	WatchStore
} from './issues/watch';
import { BuildReader } from './buildlog/reader';
import { usableRoots, type FileRoots } from './files/docfile';
import { BUILTIN_PLUGINS } from './plugins/builtin';
import { FLEET_PLUGIN } from './plugins/fleet';
import { FLEET_FIRST_VERSION } from '../fleet';
import {
	changePlugin,
	chooseRole,
	defaultConfigDir,
	PLUGINS_FILE,
	PluginConfigFile,
	type PluginChange
} from './plugins/config';
import { defaultPluginsDir } from './plugins/installed';
import {
	bundledPluginsDir,
	loadBundledPlugins,
	loadInstalledPlugins,
	uiFile
} from './plugins/loader';
import { PluginRegistry } from './plugins/registry';
import {
	exportSharedReviews,
	retirePlugins,
	sharedReviewDir,
	sharedReviewExportDir
} from './plugins/retired';
import { ServicePorts } from './plugins/ports';
import { launchable, ServiceManager } from './plugins/services';
import { AppHost } from './apps/host';
import { Sandboxes } from './apps/sandbox';
import { parseSlotKey, type SlotKey, type SlotQuery } from '../plugins/keys';
import { defaultDeps } from './passages/checks';
import { ConsentStore, consentFileFor } from './passages/consent';
import { ReachedStore, reachedFileFor } from './passages/reached';
import { PassageService } from './passages/service';
import { Messenger } from './store/messenger';
import { FirstmateSession, type LockState } from './sessions/firstmate';
import { launchHold } from './sessions/launch';
import { firstmateTmux } from './sessions/tmux';
import { resolveSessionBackend } from './sessions/choice';
import { refuseUpgrade, TerminalServer, isTerminalUrl } from './sessions/terminal';
import { CrewService } from './crew/service';
import { spawnGeneration, WorkerFeeds } from './crew/feeds';
import { CrewStructureReader } from './crewstructure/reader';
import { taskCrew } from './crewstructure/task';
import { DiscussionStore, discussionsFileFor } from './crew/store';
import { ChatFeed, homeTranscripts, projectsDir } from './sessions/transcript';
import { archiveDirFor, ChatArchive } from './chatarchive/archive';
import { ArchiveSync } from './chatarchive/sync';
import { HostRouter, MISDIRECTED } from './hostroutes/router';
import { SeenAddresses } from './hostroutes/seen';
import { localhostName } from '../plugins/addresses';
import { VaultService } from './vault';
import { defaultStateDir, isInside, MessageStore, storeFileFor } from './store/store';
import { DocumentsService } from './documents/service';
import { Library } from './documents/library';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type {
	DecisionsView,
	FirstmateSessionView,
	FleetView,
	Health,
	HeadroomView,
	MessagesView,
	RailInsights,
	TaskSummary,
	TimeView
} from '../types';
import type {
	PluginPageView,
	PluginsView,
	Role,
	RoleProvider,
	RoleView,
	ServiceView,
	SlotView
} from '../plugins/types';
import { ROLE_WORDS } from '../plugins/words';
import type { PullRequestTabs } from '../plugins/pullrequests';
import type { InboxView } from '../inbox';
import { CREW_SCHEMA, type CrewView } from '../crew';
import { createMonitor, type MonitorService } from './monitor/service';
import { builtProbe, SoundingsService } from './soundings/service';
import {
	currentVitals,
	setFootprint,
	startVitals,
	stopVitals,
	vitalsHistory
} from './soundings/vitals';
import { systemDeps } from './soundings/probe-main';
import { probe } from './soundings/probe';
import { which as whichOnPath } from './sessions/tmux';
import {
	cloudSettings,
	localCloudFleets,
	localComms,
	localFleet,
	localFleetReviews
} from './cloud/local';
import { ChatMentions } from './cloud/chat-mentions';
import type { CommsSnapshot } from '../comms';
import { ghPr } from './cloud/fleet-reviews';
import { ShipEvents, ShipEventWatch, type Readiness } from './cloud/ship-events';
import { FleetNotify, PreviewHub } from './cloud/notifications';
import { fleetAlert } from '../notifications';
import { NotifyRules, type StepNotify } from './cloud/notify-rules';
import type { OutgoingShipEvent } from '../shipevents';
import { cloudDir } from './cloud/settings';
import { parseFleetsList, type CloudFleets } from './cloud/fleets';
import { NO_FLEET, chooseFleet, teamFleetsOf, type FleetsView } from '../fleets';

/**
 * Process-wide wiring: one adapter, one collector, one evidence reader, one
 * messenger, one plugin registry and one session manager. The CLI passes the
 * resolved Firstmate paths through WHEELHOUSE_FIRSTMATE_DIR and WHEELHOUSE_HOME,
 * and the message store's directory through WHEELHOUSE_STATE_DIR; the plugins
 * file is read from the config directory (see defaultConfigDir). In development
 * the same variables can be set by hand. The runtime starts the Firstmate
 * session, when none is running, on tmux's default server, or on the one
 * WHEELHOUSE_TMUX_SOCKET (--tmux-socket) names; WHEELHOUSE_SESSION_BACKEND (--session-backend) and
 * WHEELHOUSE_HERDR_SESSION (--herdr-session) choose herdr instead (see
 * sessions/choice.ts for how the backend is decided); and WHEELHOUSE_SKIP_PERMISSIONS=0 (--no-skip-permissions) starts it without
 * --dangerously-skip-permissions. WHEELHOUSE_RESTARTED=1 (a server the CLI's
 * watcher restarted) starts no session at all.
 * Stored on globalThis so Vite's module reloading does not start a second
 * collector, so the CLI can shut it down, and so the HTTP server (the CLI's,
 * or Vite's in development) can hand WebSocket upgrades for the terminal drawer
 * to `upgrade`, which SvelteKit's request handler never sees.
 */

export type Runtime =
	| {
			configured: true;
			events: EventsService | null;
			eventsConnection: EventsConnection | null;
			install: FirstmateInstall;
			/** Where it was found: --firstmate, the folder Wheelhouse ran in, or the setup wizard's record. */
			source: InstallSource;
			adapter: FirstmateAdapter;
			/** Read-only looks at second mates' terminals, on the captain's ask. */
			matePeeks: MatePeeks;
			/** Second mates' tasks, by `<task>@<mate>`: their logs, consoles, previews and feedback. */
			mateTasks: MateTasks;
			/** Forwards that bring remote second mates' previews to this computer. */
			forwards: PreviewForwards;
			/** The links to second mates on Fleetyard machines: their state, test, wake and fixes. */
			mateLinks: MateLinks;
			collector: Collector;
			bell: ShipsBell;
			evidence: EvidenceReader;
			messenger: Messenger | null;
			plugins: PluginRegistry;
			/** The captain's plugins file, which the Plugins pages change. */
			pluginsFile: PluginConfigFile;
			/** Wheelhouse's agent material, synced again when the review surface, harness or Firstmate changes. */
			skill: MaterialSync;
			/** Plugin companion services; null when the state directory cannot hold their logs. */
			services: ServiceManager | null;
			/** MCP apps: the host that talks to plugins' MCP servers, and the sandbox they render in. */
			apps: AppHost;
			sandbox: Sandboxes;
			firstmate: FirstmateSession;
			chat: ChatFeed;
			/** Crew discussions: the captain talking to a worker directly, opened from its task's page. */
			crew: CrewService;
			/** Each discussion's worker conversation, followed like the chat. */
			workerFeeds: WorkerFeeds;
			/** How each task's crew worked inside it (its Claude Code helpers), for the Timeline's crew lanes. */
			crewStructure: CrewStructureReader;
			/** Every chat record of every Firstmate session; null when the state directory is inside the home. */
			archive: ChatArchive | null;
			archiveSync: ArchiveSync | null;
			/** The captain's 👍 on chat messages; null when the state directory is inside the home. */
			reactions: ReactionStore | null;
			/** When the captain last cleared the chat's view; null when the state directory is inside the home. */
			cleared: ClearedStore | null;
			/** The New task conversations; null when the state directory is inside the home. */
			specs: SpecStore | null;
			terminals: TerminalServer;
			passages: PassageService;
			insights: InsightsService;
			build: BuildReader;
			inbox: InboxService;
			/** Changes made on the Vault page, through the bundled wh-vault. */
			vault: VaultService;
			/** Requests for `*.localhost` names, handed to the plugin whose host route answers each. */
			hosts: HostRouter;
			/** The addresses on this computer Wheelhouse has shown (task status, decision cards, Firstmate's replies). */
			seen: SeenAddresses;
			/** Wheelhouse's own ports: the CLI's server, and the MCP app sandboxes. */
			reservedPorts: () => number[];
			/** Soundings: the health check of this computer and of Wheelhouse (experimental). */
			soundings: SoundingsService;
			/** The Monitor on the Health page: Claude sessions, agent windows and the programs they started. */
			monitor: MonitorService;
			/** Task records, prototypes and the library: the Documents page and its links. */
			documents: DocumentsService;
	  }
	| {
			configured: false;
			error: string;
			/** Nothing named a Firstmate: the setup wizard (/setup) can set one up. */
			missing: boolean;
	  };

interface RuntimeHolder {
	runtime: Promise<Runtime> | null;
	shutdown: () => void;
	busy: () => Promise<string[]>;
	upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
	request: (req: IncomingMessage, res: ServerResponse) => boolean;
}

const KEY = Symbol.for('wheelhouse.runtime');
const g = globalThis as unknown as Record<symbol, RuntimeHolder | undefined>;

interface CreateOptions {
	/** Start the Firstmate session when none is running (default: unless WHEELHOUSE_RESTARTED=1). */
	startSession?: boolean;
}

async function create(env: NodeJS.ProcessEnv, opts: CreateOptions = {}): Promise<Runtime> {
	const resolved = resolveInstall({
		firstmate: env.WHEELHOUSE_FIRSTMATE_DIR || undefined,
		home: env.WHEELHOUSE_HOME || undefined,
		cwd: process.cwd(),
		env,
		remembered: readRemembered(defaultConfigDir(env))
	});
	if (!resolved.ok) return { configured: false, error: resolved.error, missing: resolved.missing };
	const install = resolved.install;
	const compatibility = await checkCompatibility(install);
	// Firstmate's scripts reach its session's tmux server, and those reading a crewmate's
	// terminal reach the server that worker is on, however Wheelhouse itself was launched.
	const tmuxSocket = env.WHEELHOUSE_TMUX_SOCKET || null;
	const adapter = createScriptAdapter(install, {
		tmux: firstmateTmux({
			tmuxSocket,
			homeDir: install.homeDir,
			firstmateDir: install.firstmateDir,
			env
		}),
		crew: crewTmux({ homeDir: install.homeDir, tmuxSocket, env })
	});
	const evidence = new EvidenceReader({
		dataDir: path.join(install.homeDir, 'data'),
		useGh: env.WHEELHOUSE_NO_GH !== '1',
		evidenceDir: env.WHEELHOUSE_NM_EVIDENCE_DIR || undefined,
		logsDir: env.WHEELHOUSE_NM_LOGS_DIR || undefined
	});
	const insights = createInsights(install, env);
	const build = new BuildReader({
		homeDir: install.homeDir,
		evidence,
		logsDir: env.WHEELHOUSE_NM_LOGS_DIR || path.join(env.HOME ?? '', '.no-mistakes', 'logs'),
		claudeProjectsDir: env.WHEELHOUSE_NO_USAGE === '1' ? null : projectsDir(env),
		env,
		useGh: env.WHEELHOUSE_NO_GH !== '1'
	});
	// The collector is made below; a change request is only routed once it exists.
	const messaging = await createMessenger(install, compatibility, adapter, env, (id) =>
		collector.changeRoute(id)
	);
	const passages = await createPassages(install, env);
	const bell = new ShipsBell();
	const events = await EventsService.open(defaultConfigDir(env), install.homeDir);
	events?.start((reason) =>
		bell.ring({
			id: `events-paused:${Date.now()}`,
			kind: 'events-paused',
			title: 'Events source paused',
			text: reason,
			taskId: null,
			projectId: null,
			captain: true,
			actions: [{ kind: 'open', label: 'Open Sources', href: '/fleet/events', external: false }]
		})
	);
	const eventsConnection = new EventsConnection(
		install,
		events.store
			? path.dirname(events.store.outbox)
			: path.join(defaultConfigDir(env), 'events-disabled'),
		path.resolve(bundledPluginsDir(env), '..', 'firstmate-extension'),
		env
	);
	const collector = new Collector({
		adapter,
		compatibility,
		install,
		version,
		evidence,
		ledger: new LedgerReader(path.join(install.homeDir, 'state', 'fleet-ledger.jsonl'), {
			keepCleanedDays: keepCleanedDays(env)
		}),
		registry: async (dataDir) =>
			parseProjectsRegistry(await readFile(path.join(dataDir, 'projects.md'), 'utf8')),
		generation: (taskId) => spawnGeneration(install.homeDir, taskId),
		messenger: messaging.messenger,
		messagingUnavailable: messaging.reason ?? undefined,
		passages,
		insights,
		build,
		bell,
		process: () => currentVitals()
	});
	const soundings = createSoundings(env, bell);
	startVitals({ snapshot: () => collector.snapshotTiming(), tidy: () => soundings.on });
	soundings.start();
	const providerSwitcher = new ProviderSwitcher({
		homeDir: install.homeDir,
		firstmateDir: install.firstmateDir,
		adapter,
		automaticSwitching: async () => (await featureSettings(env)).automaticProviderSwitching,
		providerViews: () => insights.providerViews(),
		env
	});
	collector.subscribe((event) => {
		if (event.type === 'fleet') void providerSwitcher.observe(event.data).catch(() => {});
	});
	collector.start();
	const inbox = new InboxService({
		sources: () => ({
			tasks: collector.getFleet().tasks,
			read: collector.getFleet().generatedAt !== null,
			row: (id) => collector.row(id),
			backlog: (id) => collector.backlog(id),
			ledger: (id) => collector.ledgerTask(id),
			messages: messaging.messenger?.view().messages ?? [],
			homeDir: install.homeDir,
			secondMates: collector.secondMateRecords()
		}),
		dataDir: () => collector.dataDirectory(),
		messenger: messaging.messenger,
		unavailable: () => collector.health().messaging.reason,
		answered: await openAnswered(install, env),
		following: await openFollowing(install, env)
	});
	const pluginsFile = new PluginConfigFile(path.join(defaultConfigDir(env), PLUGINS_FILE));
	// Launch logs and service ports live in Wheelhouse's own state directory, never in the Firstmate home.
	const serviceState = defaultStateDir(env);
	const serviceStateOk = !isInside(serviceState, install.homeDir);
	// Bundled and installed plugins load once, at startup; `wheelhouse plugin` restarts a running Wheelhouse to load a change (cli/running.ts).
	const pluginsDir = defaultPluginsDir(env);
	// A retired plugin (Docket's, now Fleet → Knowledge) is removed before anything loads it.
	await retirePlugins(pluginsDir, defaultConfigDir(env), (line) => console.warn(line)).catch(
		(e: unknown) => console.warn(`Retired plugins: ${(e as Error).message}`)
	);
	// The retired Shared review plugin's past review bundles are copied out of its desk's folder, once.
	const reviewExport = sharedReviewExportDir(serviceState);
	await exportSharedReviews(sharedReviewDir(serviceState, env), reviewExport).then(
		(copied) => {
			if (copied.length)
				console.warn(
					`Copied ${copied.length} past Shared review bundle${copied.length === 1 ? '' : 's'} to ${reviewExport}.`
				);
		},
		(e: unknown) => console.warn(`Shared review export: ${(e as Error).message}`)
	);
	const [bundled, installed] = await Promise.all([
		loadBundledPlugins(bundledPluginsDir(env)),
		loadInstalledPlugins(pluginsDir)
	]);
	const problems = [...bundled.problems, ...installed.problems];
	for (const p of problems) if (p.state === 'failed') console.warn(p.reason);
	if (bundled.error) console.warn(`Bundled plugins: ${bundled.error}`);
	if (installed.error) console.warn(`Installed plugins: ${installed.error}`);
	const plugins = new PluginRegistry(
		BUILTIN_PLUGINS,
		{
			fleet: () => collector.getFleet(),
			worktree: (id) => collector.row(id)?.worktree.path ?? null,
			home: () => install.homeDir,
			changedFiles: async (id) => {
				// A second mate's task: its changes as its task page shows them.
				if (parseMateTaskId(id)) {
					const d = await mateTasks.changes(id);
					return d.available ? d.value.files.map((f) => f.path) : null;
				}
				const wt = collector.row(id)?.worktree;
				if (!wt?.present) return null;
				const d = await evidence.diff(wt.path);
				return d.available ? d.value.files.map((f) => f.path) : null;
			},
			// Read when a provider asks, after crewStructure below exists.
			crewStructure: (id) => taskCrew(collector, crewStructure, id),
			config: () => pluginsFile.current(),
			configFile: pluginsFile.file,
			loopbackAddresses: () => seen.list(),
			reservedPorts: () => reservedPorts(),
			hostedPreviews: () => hostedView(reservedPorts()),
			// The `cloud` capability: the captain's fleets, through this Mac's pairing.
			cloudFleets: (method, p, body) => localCloudFleets(env).call(method, p, body),
			servicePorts: serviceStateOk
				? new ServicePorts(
						path.join(
							path.dirname(storeFileFor(serviceState, install.homeDir)),
							'service-ports.json'
						)
					)
				: null,
			env
		},
		{
			dir: pluginsDir,
			plugins: [...bundled.installed, ...installed.installed],
			problems,
			error: installed.error
		}
	);
	void watchIssues(
		new IssueWatcher({
			read: () => plugins.builtinFleetValue(WATCH_PLUGIN, WATCH_PROVIDER),
			settings: async () =>
				(await pluginsFile.current()).config.plugins[WATCH_PLUGIN]?.settings ?? {},
			ring: (draft) => bell.ring(draft),
			send: messaging.messenger ? (input) => messaging.messenger!.send(input) : null,
			// Kept per home, beside its message store; in memory only when the state directory is refused.
			store: serviceStateOk
				? await WatchStore.open(watchFileFor(serviceState, install.homeDir))
				: WatchStore.memory(),
			log: (m) => console.warn(m)
		}),
		() => !!collector.getFleet().collectedAt
	);
	// The captain's PRs put to their fleets: merged or closed is told to the fleet, and each
	// new PR of a project opted in is asked for. Only while Fleet can reach Fleetyard.
	watchFleetReviews(async () =>
		collector.getFleet().collectedAt && (await plugins.capable(FLEET_PLUGIN, 'cloud'))
			? collector.getFleet().tasks
			: null
	);
	// This ship's work told to its fleet (cloud/ship-events.ts): only while this Mac is
	// connected and Fleet is on, only to the captain's current fleet while its Fleet chat
	// is on, and only what the captain shares.
	watchShipEvents(collector, env, async (wanted) => {
		if (!(await plugins.capable(FLEET_PLUGIN, 'cloud'))) return { ok: false, why: 'Fleet is off.' };
		const got = await fleetToTell(env, wanted);
		return got.ok ? { ok: true, fleets: got.fleets.map((f) => f.slug) } : got;
	});
	const services = serviceStateOk
		? new ServiceManager({ logDir: path.join(serviceState, 'services'), env })
		: null;
	const session = resolveSessionBackend({
		env,
		configDir: defaultConfigDir(env),
		homeDir: install.homeDir
	});
	const firstmate = new FirstmateSession({
		firstmateDir: install.firstmateDir,
		homeDir: install.homeDir,
		stateDir: defaultStateDir(env),
		lock: () => lockState(adapter),
		skipPermissions: env.WHEELHOUSE_SKIP_PERMISSIONS !== '0',
		sessionBackend: session.backend,
		backendProblem: session.error,
		tmuxSocket: env.WHEELHOUSE_TMUX_SOCKET || null,
		herdrSession: session.herdrSession,
		piProvider: () => savedPiProvider(env),
		env
	});
	const archive = await openArchive(install, env);
	const transcripts = new Map<string, boolean>();
	const archiveSync = archive
		? new ArchiveSync({
				archive,
				discover: () =>
					homeTranscripts(
						{ firstmateDir: install.firstmateDir, projectsDir: projectsDir(env) },
						transcripts
					)
			})
		: null;
	const chat = new ChatFeed({
		archive: archiveSync?.hook,
		status: () => firstmate.status(),
		locate: (state, harness = 'claude') => firstmate.locate(state, harness),
		decode: (raw, harness) => firstmate.decode(raw, harness),
		snapshot: (session) => firstmate.snapshot(session.state, session.harness ?? 'claude')
	});
	const crew = new CrewService({
		store: serviceStateOk
			? await DiscussionStore.open(
					discussionsFileFor(serviceState, install.homeDir),
					install.homeDir
				)
			: DiscussionStore.memory(install.homeDir),
		homeDir: install.homeDir,
		steer: async (taskId, body) => {
			const r = await adapter.steer(taskId, body);
			return r.ok ? { ok: true } : { ok: false, error: r.error.message };
		},
		tell: messaging.messenger
			? async (requestId, text) => {
					const r = await messaging.messenger!.send({ requestId, text, taskId: null });
					return r.ok && r.message.delivery !== 'failed';
				}
			: null,
		task: (id) => collector.getFleet().tasks.find((t) => t.id === id) ?? null
	});
	const workerFeeds = new WorkerFeeds({
		homeDir: install.homeDir,
		projectsDir: env.WHEELHOUSE_NO_USAGE === '1' ? null : projectsDir(env),
		busy: (id) => !!collector.getFleet().tasks.find((t) => t.id === id)?.busy
	});
	const crewStructure = new CrewStructureReader({
		homeDir: install.homeDir,
		projectsDir: env.WHEELHOUSE_NO_USAGE === '1' ? null : projectsDir(env)
	});
	archiveSync?.start();
	chat.keepArchiving();
	// MCP apps render on loopback origins of their own, one for each MCP server (at the
	// hosted environment's URL for its port in one, see apps/sandbox.ts).
	const ownPort = Number(URL.parse(env.WHEELHOUSE_URL ?? '')?.port) || null;
	const sandbox = new Sandboxes({
		hosted: () => hostedPreviews()?.pattern ?? null,
		pagePort: () => ownPort
	});
	const apps = new AppHost({
		registry: plugins,
		serviceView: (q) => serviceView(plugins, services, q),
		toolCall: (id) => chat.toolCall(id),
		sandbox: (key, csp) => sandbox.url(key, csp),
		version
	});
	// The skills tell Firstmate the review surface in use, so they are current before Firstmate starts.
	const skill = materialSync(install, env, plugins, (line) => console.log(line));
	collector.setMaterial(() => skill.view());
	await skill.sync();
	// Not after a restart of Wheelhouse's own server, nor before setup is done with it (launch.ts).
	const held = launchHold(env, opts.startSession);
	if (held) console.log(`Firstmate:  ${held}`);
	else void startFirstmate(firstmate);
	watchSession(firstmate, bell);
	const terminals = new TerminalServer({ resolve: firstmate.terminal });
	// The wh-vault packaged beside the bundled plugins (dist/wh-vault.js), as the Vault plugin finds it.
	const vault = new VaultService({
		cli: path.resolve(bundledPluginsDir(env), '..', 'dist', 'wh-vault.js'),
		configDir: defaultConfigDir(env),
		env
	});
	// The addresses on this computer Wheelhouse has shown, for plugins (ctx.loopbackAddresses).
	const documents = openDocuments(install, env, collector);
	const seen = new SeenAddresses({
		sources: async () => [
			collector.getFleet(),
			await inbox.view(),
			chat.snapshot(),
			// Where the Documents pages' prototypes last ran.
			(await documents.index().catch(() => null))?.prototypes.map((p) => p.url) ?? []
		]
	});
	// Wheelhouse's own ports (ctx.reservedPorts): the CLI's server, and the MCP app sandboxes.
	const reservedPorts = () => [
		...(ownPort ? [ownPort] : []),
		...sandbox.ports(),
		...firstmate.ports()
	];
	// A remote second mate's previews come to this computer over its SSH alias (forwards.ts).
	const forwards = new PreviewForwards({ env });
	const mateTasks = new MateTasks({
		adapter,
		mates: () => collector.getFleet().secondMates,
		forwards,
		evidence,
		// A remote second mate's task worktree: read-only git over its SSH alias.
		remoteGit: new RemoteGit({ env: scriptEnv(env) }),
		check: (preview, origin, o) => previewProber().check(preview, origin, o)
	});
	collector.setMateFacts((id) => mateTasks.facts(id));
	// A second mate on a Fleetyard machine: its link, as this computer's connector last saw it.
	const mateLinks = new MateLinks({ env: scriptEnv(env) });
	collector.setMateLinks((id) => mateLinks.cached(id));
	// Each collected fleet checks the review surface again, so the skills follow the fleet's
	// projects and plugins.json edits made outside Wheelhouse; MaterialSync syncs only on a change.
	collector.subscribe((e) => {
		if (e.type !== 'fleet') return;
		mateTasks.retain();
		void mateTasks.refresh().catch(() => {});
		mateLinks.refresh(e.data.secondMates);
		if (!e.data.collectedAt) return;
		void skill.sync().catch(() => {});
	});
	const hosts = new HostRouter({
		route: (hostname) => plugins.hostRoute(hostname),
		loopbackAddresses: () => seen.list(),
		reservedPorts,
		hostedPreviews: () => hostedView(reservedPorts()),
		log: (m) => console.warn(m)
	});
	return {
		configured: true,
		events,
		eventsConnection,
		install,
		source: resolved.source,
		adapter,
		matePeeks: new MatePeeks(adapter),
		mateTasks,
		forwards,
		mateLinks,
		collector,
		bell,
		evidence,
		messenger: messaging.messenger,
		plugins,
		pluginsFile,
		skill,
		services,
		apps,
		sandbox,
		firstmate,
		chat,
		crew,
		workerFeeds,
		crewStructure,
		archive,
		archiveSync,
		reactions: await openReactions(install, env),
		cleared: await openCleared(install, env),
		specs: await openSpecs(install, env),
		terminals,
		passages,
		insights,
		build,
		inbox,
		vault,
		hosts,
		seen,
		reservedPorts,
		soundings,
		monitor: createMonitor(env, install.homeDir),
		documents
	};
}

/**
 * Task records and prototypes read from the home, and the library: a git
 * repository beside the message store (none when the state directory is
 * inside the home, so nothing of Wheelhouse's is written there).
 */
function openDocuments(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv,
	collector: Collector
): DocumentsService {
	const stateDir = defaultStateDir(env);
	const inHome = isInside(stateDir, install.homeDir);
	return new DocumentsService({
		home: install.homeDir,
		library: inHome
			? null
			: new Library(path.join(path.dirname(storeFileFor(stateDir, install.homeDir)), 'library')),
		libraryProblem: inHome
			? `The Wheelhouse state directory ${stateDir} is inside the Firstmate home, so the library cannot be kept.`
			: null,
		fleet: () => collector.getFleet(),
		answers: async (url) => {
			const c = await previewProber().check(
				{ url, reportedAt: new Date().toISOString() },
				'http://localhost'
			);
			return c.state === 'live' || c.state === 'blocked';
		}
	});
}

/**
 * Soundings (server/soundings/service.ts): scans with the probe built beside
 * the CLI (dist/soundings-probe.js) under `nice`, or, in a development server
 * without it, in this process with each tool under `nice`; writes its reports
 * with the preview helper's `claude -p` runner. It does nothing while the
 * experimental feature is off.
 */
function createSoundings(env: NodeJS.ProcessEnv, bell: ShipsBell): SoundingsService {
	return new SoundingsService({
		stateDir: defaultStateDir(env),
		configDir: defaultConfigDir(env),
		enabled: async () => (await featureSettings(env)).soundings,
		vitals: () => currentVitals(),
		vitalsHistory,
		setFootprint,
		ring: (draft) => void bell.ring(draft),
		run: runBounded,
		probeFile: builtProbe(path.resolve(bundledPluginsDir(env), '..', 'dist')),
		scanHere: (opts) => probe(systemDeps({ nice: true }), opts),
		// Loaded when a report is written: the preview helper reads the runtime itself.
		runHelper: async (...args) => (await import('./previewhelper')).runHelper(...args),
		helperDeps: { env, run: runBounded, fetch, find: (name) => whichOnPath(name, env.PATH) },
		env
	});
}

/** How often the issue watcher looks; the plugin's own reads are cached for two minutes. */
const ISSUE_WATCH_MS = 60_000;
let issueWatch: ReturnType<typeof setInterval> | null = null;

/**
 * Look at the watched GitHub issues once a minute, once the collector has read
 * the fleet (before that no project is on, and nothing can be decided).
 */
function watchIssues(watcher: IssueWatcher, ready: () => boolean): void {
	if (issueWatch) clearInterval(issueWatch);
	issueWatch = setInterval(() => {
		if (ready()) void watcher.tick().catch(() => {});
	}, ISSUE_WATCH_MS);
	issueWatch.unref?.();
}

/** How often the PRs put to fleets are looked at; each open PR's GitHub read is kept two minutes. */
const FLEET_REVIEWS_MS = 60_000;
let fleetReviewWatch: ReturnType<typeof setInterval> | null = null;

/** Sweep the PRs put to fleets once a minute (cloud/fleet-reviews.ts), while there are tasks to look at. */
function watchFleetReviews(tasks: () => Promise<TaskSummary[] | null>): void {
	if (fleetReviewWatch) clearInterval(fleetReviewWatch);
	fleetReviewWatch = setInterval(() => {
		void tasks()
			.then((t) => (t ? localFleetReviews().sweep(t) : undefined))
			.catch((e) => console.warn(`fleet reviews: ${(e as Error)?.message ?? e}`));
	}, FLEET_REVIEWS_MS);
	fleetReviewWatch.unref?.();
}

const SHIP_EVENTS = Symbol.for('wheelhouse.ship-events');
/**
 * The fleet this ship's events and Fleet alerts go to: the captain's current one (`wanted`,
 * the slug they last picked), when this Mac is in it, none otherwise, or why nothing goes
 * out (not connected, or that fleet's Fleet chat is off).
 */
async function fleetToTell(
	env: NodeJS.ProcessEnv,
	wanted: string | null
): Promise<{ ok: true; fleets: { slug: string; name: string }[] } | { ok: false; why: string }> {
	if (!(await cloudSettings(env).read()).settings.device)
		return { ok: false, why: 'This Mac is not connected to a gateway.' };
	const fleets = await currentFleets(wanted);
	if (!fleets.list) return { ok: false, why: fleets.error ?? 'Your fleets could not be read.' };
	const f = fleets.current;
	if (!f || f.kind !== 'company' || !f.thisShip) return { ok: true, fleets: [] };
	// The fleet document says whether its chat is on, for the fleet this Mac is connected to.
	const doc = (await localFleet().read())?.document ?? null;
	const chat =
		doc && (doc.org.slug === f.slug || doc.org.id === f.id) ? doc.features.fleet_chat : null;
	if (chat && !chat.on) return { ok: false, why: `Fleet chat is off for ${f.name}.` };
	return { ok: true, fleets: [{ slug: f.slug, name: f.name }] };
}

const gse = globalThis as unknown as Record<
	symbol,
	{ events: ShipEvents; unsubscribe: () => void } | undefined
>;

/** Tell the fleets what this ship's work does, from each fleet view the collector builds. */
function watchShipEvents(
	collector: Collector,
	env: NodeJS.ProcessEnv,
	ready: (current: string | null) => Promise<Readiness>
): void {
	gse[SHIP_EVENTS]?.unsubscribe();
	gse[SHIP_EVENTS]?.events.stop();
	const events = new ShipEvents(path.join(cloudDir(defaultConfigDir(env)), 'ship-events.json'), {
		ready,
		send: (slug, list) =>
			localCloudFleets(env).ask('POST', `/v1/fleets/${encodeURIComponent(slug)}/comms/ships`, {
				events: list
			}),
		prTitle: async (url) => (await ghPr(url, env))?.title ?? null,
		log: (m) => console.warn(m)
	});
	const watch = new ShipEventWatch({
		origin: () => env.WHEELHOUSE_URL || process.env.WHEELHOUSE_URL || 'http://localhost'
	});
	const unsubscribe = collector.subscribe((e) => {
		if (e.type !== 'fleet') return;
		const news = watch.observe(e.data);
		if (!news.length) return;
		void events.take(news).catch(() => {});
		void notifyFromEvents(news, e.data, events, env).catch((err) =>
			console.warn(`fleet alerts: ${(err as Error)?.message ?? err}`)
		);
	});
	gse[SHIP_EVENTS] = { events, unsubscribe };
}

/**
 * The captain's Fleet alerts on what this ship's work did (cloud/notify-rules.ts): each
 * event a rule, a default or a passage step's Notify the fleet sends, while Fleet's
 * notifications are on and the captain shares events with the fleet (the preview's
 * stand-in sends whatever the switch says).
 */
async function notifyFromEvents(
	news: OutgoingShipEvent[],
	fleet: FleetView,
	events: ShipEvents,
	env: NodeJS.ProcessEnv
): Promise<void> {
	if (!(await fleetNotifyOn())) return;
	if (!env.WHEELHOUSE_PREVIEW_NOTIFICATIONS && !(await events.settings()).on) return;
	// Each task's passage steps that tell the fleet, by `<task>/<step label>`.
	const steps = new Map<string, StepNotify>();
	for (const e of news) {
		if (e.kind !== 'ship.task.step' || !e.step) continue;
		const step = fleet.tasks
			.find((t) => t.id === e.task.id)
			?.passage.steps.find((s) => s.label.slice(0, 40) === e.step);
		if (step?.notify) steps.set(`${e.task.id}/${e.step}`, step.notify);
	}
	await localNotify(env).rules.take(news, steps);
}

const NOTIFY = Symbol.for('wheelhouse.fleet-notify');
const gn = globalThis as unknown as Record<
	symbol,
	{ key: string; notify: FleetNotify; rules: NotifyRules; hub: PreviewHub | null } | undefined
>;

/**
 * The captain's fleet notifications and their Fleet alerts (cloud/notifications.ts,
 * cloud/notify-rules.ts), one of each per process, kept beside the cloud settings. With
 * WHEELHOUSE_PREVIEW_NOTIFICATIONS=<file>, the preview's stand-in for Fleetyard answers
 * instead of the gateway (and sends nothing anywhere).
 */
export function localNotify(env: NodeJS.ProcessEnv = process.env): {
	notify: FleetNotify;
	rules: NotifyRules;
	hub: PreviewHub | null;
} {
	const dir = cloudDir(defaultConfigDir(env));
	const previewFile = env.WHEELHOUSE_PREVIEW_NOTIFICATIONS || '';
	const key = `${dir}\n${previewFile}`;
	if (gn[NOTIFY]?.key === key) return gn[NOTIFY];
	gn[NOTIFY]?.notify.stop();
	const hub = previewFile ? new PreviewHub(path.resolve(previewFile)) : null;
	const fleets = localCloudFleets(env);
	const companyFleets = async () => {
		if (hub) return hub.fleets();
		const got = await currentFleets();
		if (!got.paired)
			return { ok: false as const, why: 'This computer is not connected to Fleetyard.' };
		if (!got.list)
			return { ok: false as const, why: got.error ?? 'Your fleets could not be read.' };
		return {
			ok: true as const,
			fleets: got.list.fleets
				.filter((f) => f.kind === 'company')
				.map((f) => ({ slug: f.slug, name: f.name }))
		};
	};
	const notify = new FleetNotify(path.join(dir, 'notifications.json'), {
		call: hub ? hub.call : (method, p, body) => fleets.ask(method, p, body),
		fleets: companyFleets,
		asks: () => rules.asks(),
		ring: (n) =>
			void getRuntime().then((r) => {
				if (r.configured) r.bell.ring(fleetAlert(n));
			}),
		preview: !!hub
	});
	const rules: NotifyRules = new NotifyRules(path.join(dir, 'notify-rules.json'), {
		send: (fleet, out) => notify.send(fleet, out),
		// Only to the current fleet, as ship events go, and only through a gateway that takes them.
		fleets: async () => {
			if (hub) return hub.fleets();
			if ((await cloudSettings(env).readStatus())?.notifies === false)
				return { ok: false, why: 'This gateway doesn’t take fleet notifications yet.' };
			return fleetToTell(env, (await gse[SHIP_EVENTS]?.events.fleet()) ?? null);
		},
		changed: () => void notify.changed().catch(() => {})
	});
	gn[NOTIFY] = { key, notify, rules, hub };
	return gn[NOTIFY];
}

/**
 * Whether Fleet's notifications are there: Fleet on with its `cloud` capability (a piece of
 * Fleet brought back from its first version, as Members was), or the preview's stand-in.
 */
export async function fleetNotifyOn(): Promise<boolean> {
	const r = await getRuntime();
	if (!r.configured || !(await fleetOn())) return false;
	return (
		!!process.env.WHEELHOUSE_PREVIEW_NOTIFICATIONS ||
		(await r.plugins.capable(FLEET_PLUGIN, 'cloud'))
	);
}

/** The sender of this ship's events, for Fleet → Membership's "Share with your fleets". */
export async function shipEvents(): Promise<ShipEvents | null> {
	const r = await getRuntime();
	return r.configured ? (gse[SHIP_EVENTS]?.events ?? null) : null;
}

/** How often the ship's bell looks at the Firstmate session for a question waiting on the captain. */
const SESSION_WATCH_MS = 5_000;
let sessionWatch: ReturnType<typeof setInterval> | null = null;

/**
 * Ring the ship's bell when Firstmate's session asks the captain something (a
 * menu on its screen), whether or not a page is showing the chat.
 */
function watchSession(firstmate: FirstmateSession, bell: ShipsBell): void {
	if (sessionWatch) clearInterval(sessionWatch);
	let looking = false;
	sessionWatch = setInterval(() => {
		if (looking) return;
		looking = true;
		void firstmate
			.status()
			.then((view) => bell.observeSession(view))
			.catch(() => {})
			.finally(() => (looking = false));
	}, SESSION_WATCH_MS);
	sessionWatch.unref?.();
}

/**
 * Insights read the no-mistakes run logs (WHEELHOUSE_NM_LOGS_DIR, else
 * ~/.no-mistakes/logs), Claude Code's transcripts for token counts (see
 * projectsDir) and quota-axi, given the provider keys Settings → Headroom maps
 * from the vault. WHEELHOUSE_NO_USAGE=1
 * turns the last two off.
 */
function createInsights(install: FirstmateInstall, env: NodeJS.ProcessEnv): InsightsService {
	const home = env.HOME ?? '';
	const noUsage = env.WHEELHOUSE_NO_USAGE === '1';
	return new InsightsService({
		homeDir: install.homeDir,
		firstmateDir: install.firstmateDir,
		logsDir: env.WHEELHOUSE_NM_LOGS_DIR || path.join(home, '.no-mistakes', 'logs'),
		nmWorktreesDir: path.join(home, '.no-mistakes', 'worktrees'),
		claudeProjectsDir: noUsage ? null : projectsDir(env),
		env,
		quotaEnv: () => quotaKeys().env(),
		readQuota: noUsage
			? async () => ({ ok: false, reason: 'Reading Claude’s limits is turned off.' })
			: undefined
	});
}

/**
 * Passage files: the captain-owned config directory (WHEELHOUSE_CONFIG_DIR,
 * else $XDG_CONFIG_HOME/wheelhouse, else ~/.config/wheelhouse) and the consent
 * and reached-step records in Wheelhouse's state directory. Neither may be inside the Firstmate
 * home: Wheelhouse never reads its configuration from there or writes to it.
 */
async function createPassages(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv
): Promise<PassageService> {
	let configDir: string | null = defaultConfigDir(env);
	let configProblem: string | null = null;
	if (isInside(configDir, install.homeDir)) {
		configProblem = `The Wheelhouse config directory ${configDir} is inside the Firstmate home, so it is not read; choose one outside it with --config-dir.`;
		configDir = null;
	}
	const stateDir = defaultStateDir(env);
	let consent: ConsentStore | null = null;
	let reached: ReachedStore | null = null;
	let consentProblem: string | null = null;
	if (isInside(stateDir, install.homeDir)) {
		consentProblem = `The Wheelhouse state directory ${stateDir} is inside the Firstmate home, so consent cannot be recorded.`;
	} else {
		consent = await ConsentStore.open(consentFileFor(stateDir, install.homeDir), install.homeDir);
		reached = await ReachedStore.open(reachedFileFor(stateDir, install.homeDir), install.homeDir);
	}
	return new PassageService({
		homeDir: install.homeDir,
		firstmateDir: install.firstmateDir,
		configDir,
		configProblem,
		consent,
		consentProblem,
		reached,
		deps: defaultDeps(env),
		useGh: env.WHEELHOUSE_NO_GH !== '1',
		ignore: [UNASSIGNED]
	});
}

/** The answered-decisions log, beside the message store; none when the state directory is inside the home. */
async function openAnswered(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv
): Promise<AnsweredLog | null> {
	const stateDir = defaultStateDir(env);
	if (isInside(stateDir, install.homeDir)) return null;
	return AnsweredLog.open(answeredFileFor(stateDir, install.homeDir), install.homeDir);
}

/** The decisions followed up in the main chat, beside the message store; none when the state directory is inside the home. */
async function openFollowing(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv
): Promise<FollowingLog | null> {
	const stateDir = defaultStateDir(env);
	if (isInside(stateDir, install.homeDir)) return null;
	return FollowingLog.open(followingFileFor(stateDir, install.homeDir), install.homeDir);
}

/** The chat archive, beside the message store; none when the state directory is inside the home. */
async function openArchive(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv
): Promise<ChatArchive | null> {
	const stateDir = defaultStateDir(env);
	if (isInside(stateDir, install.homeDir)) return null;
	try {
		return await ChatArchive.open(archiveDirFor(stateDir, install.homeDir), install.homeDir);
	} catch (e) {
		console.warn(
			`Chat archive: could not open it (${e instanceof Error ? e.message : String(e)}).`
		);
		return null;
	}
}

/** The chat's 👍 marks, beside the message store; none when the state directory is inside the home. */
async function openReactions(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv
): Promise<ReactionStore | null> {
	const stateDir = defaultStateDir(env);
	if (isInside(stateDir, install.homeDir)) return null;
	return ReactionStore.open(reactionsFileFor(stateDir, install.homeDir), install.homeDir);
}

/** When the chat's view was cleared, beside the message store; none when the state directory is inside the home. */
async function openCleared(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv
): Promise<ClearedStore | null> {
	const stateDir = defaultStateDir(env);
	if (isInside(stateDir, install.homeDir)) return null;
	return ClearedStore.open(clearedFileFor(stateDir, install.homeDir), install.homeDir);
}

/** The New task conversations, beside the message store; none when the state directory is inside the home. */
async function openSpecs(
	install: FirstmateInstall,
	env: NodeJS.ProcessEnv
): Promise<SpecStore | null> {
	const stateDir = defaultStateDir(env);
	if (isInside(stateDir, install.homeDir)) return null;
	return SpecStore.open(specsFileFor(stateDir, install.homeDir), install.homeDir);
}

/**
 * The message store lives in Wheelhouse's own state directory. Wheelhouse never
 * writes messages into the Firstmate home through `fm-inbox.sh note`; Events
 * setup separately uses Firstmate's explicit extension binding commands. A state
 * directory inside the home is refused.
 */
async function createMessenger(
	install: FirstmateInstall,
	compatibility: Compatibility,
	adapter: FirstmateAdapter,
	env: NodeJS.ProcessEnv,
	route: (taskId: string) => string | null
): Promise<{ messenger: Messenger | null; reason: string | null }> {
	const stateDir = defaultStateDir(env);
	if (isInside(stateDir, install.homeDir)) {
		return {
			messenger: null,
			reason: `The Wheelhouse state directory ${stateDir} is inside the Firstmate home; choose one outside it with --state-dir.`
		};
	}
	let store: MessageStore;
	try {
		store = await MessageStore.open(storeFileFor(stateDir, install.homeDir), install.homeDir);
	} catch (e) {
		return {
			messenger: null,
			reason: `Wheelhouse could not read its message store in ${stateDir}: ${(e as Error).message}`
		};
	}
	const inbox = compatibility.scripts.find((s) => s.purpose === MESSAGING_PURPOSE);
	const unavailable = inbox?.ok
		? null
		: `This Firstmate’s inbox does not support Wheelhouse messages: ${
				inbox?.problem ?? 'fm-inbox.sh was not checked'
			}`;
	return { messenger: new Messenger({ adapter, store, unavailable, route }), reason: null };
}

export function getRuntime(env: NodeJS.ProcessEnv = process.env): Promise<Runtime> {
	let holder = g[KEY];
	if (!holder) {
		holder = {
			runtime: null,
			shutdown: shutdownRuntime,
			busy: busyRuntime,
			upgrade: upgradeRuntime,
			request: requestRuntime
		};
		g[KEY] = holder;
	}
	holder.upgrade = upgradeRuntime;
	holder.request = requestRuntime;
	holder.busy = busyRuntime;
	holder.runtime ??= create(env);
	return holder.runtime;
}

/**
 * After the setup wizard chose a Firstmate: an unconfigured runtime is made
 * again, now finding it, without starting the session (the wizard does that
 * when the captain finishes). A runtime already connected is left as it is;
 * changing which Firstmate a running Wheelhouse uses takes a restart.
 */
export async function reconnectRuntime(env: NodeJS.ProcessEnv = process.env): Promise<Runtime> {
	const current = await getRuntime(env);
	if (current.configured) return current;
	const holder = g[KEY] as RuntimeHolder;
	holder.runtime = create(env, { startSession: false });
	return holder.runtime;
}

const PROXY_KEY = Symbol.for('wheelhouse.preview-proxy');
const proxies = globalThis as unknown as Record<symbol, PreviewProxy | undefined>;

/**
 * The preview proxy (server/previewproxy.ts), which answers `/_p/<port>/`
 * only while WHEELHOUSE_PREVIEW_PROXY=on: to the ports Wheelhouse shows,
 * never its own server's or the Firstmate session's.
 */
function previewProxy(): PreviewProxy {
	proxies[PROXY_KEY] ??= new PreviewProxy({
		shownPorts: () => currentPreviewPorts(),
		ownPorts: async () => {
			const own = Number(URL.parse(process.env.WHEELHOUSE_URL ?? '')?.port) || null;
			const r = await g[KEY]?.runtime;
			return [...(own ? [own] : []), ...(r?.configured ? r.firstmate.ports() : [])];
		},
		log: (m) => console.warn(m)
	});
	return proxies[PROXY_KEY];
}

/**
 * Take a WebSocket upgrade if it is for the preview proxy, the terminal drawer
 * or a plugin's host route; returns false for any other, leaving the socket to
 * its server.
 */
export function upgradeRuntime(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
	// The setup wizard's terminal works with or without a Firstmate.
	if (isSetupTerminalUrl(req.url)) return setupTerminals().handleUpgrade(req, socket, head);
	if (localhostName(req.headers.host) === null && previewProxy().upgrade(req, socket, head)) {
		return true;
	}
	if (localhostName(req.headers.host) !== null) {
		const runtime = g[KEY]?.runtime;
		if (!runtime) refuseUpgrade(socket, 503, 'Wheelhouse is still starting.');
		else
			void runtime.then((r) => {
				if (!r.configured || !r.hosts.upgrade(req, socket, head)) {
					refuseUpgrade(socket, 421, MISDIRECTED);
				}
			});
		return true;
	}
	if (!isTerminalUrl(req.url)) return false;
	const runtime = g[KEY]?.runtime;
	if (!runtime) {
		refuseUpgrade(socket, 503, 'Wheelhouse is still starting.');
		return true;
	}
	void runtime.then((r) => {
		if (r.configured) r.terminals.handleUpgrade(req, socket, head);
		else refuseUpgrade(socket, 503, r.error);
	});
	return true;
}

/**
 * Take an HTTP request if its Host is a `*.localhost` name, which a plugin's
 * host route may answer and SvelteKit would refuse, or it is for the preview
 * proxy; returns false for any other, leaving it to SvelteKit.
 */
export function requestRuntime(req: IncomingMessage, res: ServerResponse): boolean {
	if (localhostName(req.headers.host) === null) return previewProxy().request(req, res);
	const runtime = g[KEY]?.runtime;
	const misdirected = () => {
		res.writeHead(421, { 'content-type': 'text/plain; charset=utf-8' });
		res.end(MISDIRECTED);
	};
	if (!runtime) misdirected();
	else void runtime.then((r) => (r.configured && r.hosts.request(req, res)) || misdirected());
	return true;
}

/** What shutting down would stop: plugin services still starting. */
export async function busyRuntime(): Promise<string[]> {
	const r = await g[KEY]?.runtime;
	if (!r?.configured) return [];
	return [...(r.services?.starting() ?? []).map((k) => `the ${k} service, still starting`)];
}

/**
 * Stop polling, detach every browser terminal and kill our own in-flight
 * script runs. Firstmate is untouched: its session keeps running in tmux.
 */
export function shutdownRuntime(): void {
	const holder = g[KEY];
	setupTerminals().closeAll('Wheelhouse is closing');
	void holder?.runtime?.then((r) => {
		if (r.configured) {
			if (sessionWatch) clearInterval(sessionWatch);
			sessionWatch = null;
			if (issueWatch) clearInterval(issueWatch);
			issueWatch = null;
			if (fleetReviewWatch) clearInterval(fleetReviewWatch);
			fleetReviewWatch = null;
			gse[SHIP_EVENTS]?.unsubscribe();
			gse[SHIP_EVENTS]?.events.stop();
			gse[SHIP_EVENTS] = undefined;
			r.collector.stop();
			r.soundings.stop();
			stopVitals();
			r.events?.stop();
			r.terminals.close();
			r.chat.close();
			r.crew.stop();
			r.workerFeeds.stop();
			r.archiveSync?.stop();
			r.sandbox.close();
			r.forwards.closeAll();
			r.mateLinks.close();
		}
	});
	killAllRunning();
}

export function unconfiguredHealth(error: string): Health {
	return {
		schema: 'wheelhouse-health.v1',
		version,
		configured: false,
		firstmate: {
			dir: null,
			home: null,
			version: null,
			compatible: false,
			problems: [error],
			scripts: []
		},
		supervisor: {
			available: false,
			onWatch: null,
			reason: 'Wheelhouse is not connected to a Firstmate home.',
			observedAt: null,
			posture: null
		},
		collector: {
			intervalMs: 0,
			snapshotIntervalMs: 0,
			maxSnapshotIntervalMs: 0,
			lastAttemptAt: null,
			lastSuccessAt: null,
			consecutiveFailures: 0,
			lastError: null
		},
		ledger: { available: false, reason: null },
		messaging: { available: false, reason: error, store: null },
		passages: { configDir: null, problem: error, checksRunning: 0 },
		material: UNSYNCED_MATERIAL,
		process: null
	};
}

export function unavailableMessages(reason: string): MessagesView {
	return {
		schema: 'wheelhouse-messages.v1',
		available: false,
		reason,
		messages: [],
		receiptsAt: null,
		receiptsError: null,
		storeError: null
	};
}

export async function currentMessages(): Promise<MessagesView> {
	const r = await getRuntime();
	if (!r.configured) return unavailableMessages(r.error);
	return r.messenger
		? r.messenger.view()
		: unavailableMessages(r.collector.health().messaging.reason ?? 'Messaging is not set up.');
}

/** The open crew discussions; none (and why) when Wheelhouse has no Firstmate. */
export async function currentCrew(): Promise<CrewView> {
	const r = await getRuntime();
	return r.configured ? r.crew.view() : unavailableCrew(r.error);
}

export function unavailableCrew(reason: string): CrewView {
	return { schema: CREW_SCHEMA, available: false, reason, discussions: [] };
}

export function unconfiguredFleet(error: string): FleetView {
	return {
		schema: 'wheelhouse-fleet.v1',
		generatedAt: null,
		collectedAt: null,
		stale: true,
		staleReason: error,
		projects: [],
		tasks: [],
		secondMates: [],
		secondMatesOmitted: 0
	};
}

export async function currentFleet(): Promise<FleetView> {
	const r = await getRuntime();
	if (!r.configured) return unconfiguredFleet(r.error);
	return r.collector.getFleet();
}

export async function currentHealth(): Promise<Health> {
	const r = await getRuntime();
	return r.configured ? r.collector.health() : unconfiguredHealth(r.error);
}

const NO_SLOTS: SlotView = { schema: 'wheelhouse-slots.v1', entries: [] };

/** Plugin entries for the slots about the fleet, one project or one task. */
export async function currentSlots(q: SlotQuery): Promise<SlotView> {
	const r = await getRuntime();
	return r.configured ? r.plugins.slots(q) : NO_SLOTS;
}

export async function currentPlugins(): Promise<PluginsView> {
	const r = await getRuntime();
	if (r.configured) return r.plugins.view();
	return {
		schema: 'wheelhouse-plugins.v1',
		supported: [],
		config: { file: null, error: null },
		installed: { dir: null, error: null },
		plugins: [],
		enabled: {},
		suggested: [],
		roles: []
	};
}

/** The menu sections of the bundled plugins that are on (lib/nav.ts PLUGIN_SECTIONS), in order. */
export async function currentNavSections(): Promise<string[]> {
	const r = await getRuntime();
	return r.configured ? r.plugins.navSections() : [];
}

/**
 * Whether the Fleet plugin, bundled with Wheelhouse, is on: its menu section,
 * pages, header chip and the team knowledge Firstmate and its crews reach
 * through it. Off, there is no Fleet anywhere; the pairing with the gateway
 * and remote access, which are Wheelhouse's own, stay as they are.
 */
export async function fleetOn(): Promise<boolean> {
	const r = await getRuntime();
	return r.configured && r.plugins.isOn(FLEET_PLUGIN);
}

/**
 * Whether Fleet's later pieces are there: its comms, team knowledge and reviews by the fleet.
 * Fleet's first version (lib/fleet.ts) is its Overview alone, so they wait while it is.
 */
export async function fleetLaterOn(): Promise<boolean> {
	return !FLEET_FIRST_VERSION && (await fleetOn());
}

/**
 * The captain's fleets through this Mac's pairing, while the Fleet plugin is on and its
 * manifest asks for the `cloud` capability; null otherwise, and in Fleet's first version,
 * where fleets are made and joined on Fleetyard alone.
 */
export async function fleetCloud(): Promise<CloudFleets | null> {
	const r = await getRuntime();
	return !FLEET_FIRST_VERSION && r.configured && (await r.plugins.capable(FLEET_PLUGIN, 'cloud'))
		? localCloudFleets()
		: null;
}

/**
 * Whether Fleet → Chat is there: Fleet on and Settings → Experimental → Crew chat on, in
 * Fleet's first version too. Chat is the one piece of the fleet's comms it brings back.
 */
export async function fleetChatOn(): Promise<boolean> {
	return (await fleetOn()) && (await featureSettings()).crewChat;
}

/**
 * The captain's fleets for the comms routes (`/api/fleet/comms*`): Fleet → Comms past
 * Fleet's first version, or Fleet → Chat while it is on; null otherwise.
 */
export async function commsCloud(): Promise<CloudFleets | null> {
	const later = await fleetCloud();
	if (later) return later;
	const r = await getRuntime();
	return r.configured && (await fleetChatOn()) && (await r.plugins.capable(FLEET_PLUGIN, 'cloud'))
		? localCloudFleets()
		: null;
}

const CHAT_MENTIONS = Symbol.for('wheelhouse.chat-mentions');

/**
 * Starts listening, once per process, for the captain's first mate @mentioned in Fleet → Chat
 * (cloud/chat-mentions.ts): each mention heard live becomes one note to Firstmate.
 */
export function startChatMentions(): void {
	const g = globalThis as unknown as Record<symbol, boolean | undefined>;
	if (g[CHAT_MENTIONS]) return;
	g[CHAT_MENTIONS] = true;
	const mine = new Map<string, string>();
	const mentions = new ChatMentions({
		on: fleetChatOn,
		async me(slug) {
			const kept = mine.get(slug);
			if (kept) return kept;
			const cloud = await commsCloud();
			const got = cloud ? await cloud.machines(slug) : null;
			const id = got?.ok ? (got.value.machines.find((m) => m.thisShip)?.owner.id ?? null) : null;
			if (id) mine.set(slug, id);
			return id;
		},
		async channel(slug, topic) {
			const cloud = await commsCloud();
			const got = cloud
				? await cloud.ask<CommsSnapshot>(
						'GET',
						`/v1/fleets/${encodeURIComponent(slug)}/comms/snapshot`
					)
				: null;
			const t = got?.ok ? got.value.topics.find((x) => x.id === topic) : null;
			return t?.kind === 'channel' ? t.title : null;
		},
		async note() {
			const r = await getRuntime();
			const messenger = r.configured ? r.messenger : null;
			if (!messenger) return null;
			return async (requestId, text) => {
				const sent = await messenger.send({ requestId, text, taskId: null });
				return { ok: sent.ok && sent.message.delivery !== 'failed' };
			};
		}
	});
	localComms().tail.subscribe((slug, record) => void mentions.heard(slug, record));
}

/**
 * The same way to the captain's fleets, for Fleet → Members, which reads a fleet's people
 * and machines in Fleet's first version too; null while Fleet is off or has no `cloud`.
 */
export async function fleetMembersCloud(): Promise<CloudFleets | null> {
	const r = await getRuntime();
	return r.configured && (await r.plugins.capable(FLEET_PLUGIN, 'cloud'))
		? localCloudFleets()
		: null;
}

/**
 * The captain's fleets for Fleet's pages and the header's fleet switcher: the Fleet plugin's
 * `fleets` provider (`GET /v1/fleets` through its `cloud` capability, kept a minute), team
 * fleets only (there is no personal fleet), and the fleet selected: none when `wanted` (the
 * fleet cookie) is `NO_FLEET`, else the one it names while the captain is still in it, else
 * the fleet document's.
 */
export async function currentFleets(wanted: string | null = null): Promise<FleetsView> {
	const none: FleetsView = { paired: false, list: null, error: null, current: null };
	const r = await getRuntime();
	if (!r.configured) return none;
	if (!(await cloudSettings().read()).settings.device) return none;
	const paired = { ...none, paired: true };
	let got = await r.plugins.builtinFleetValue(FLEET_PLUGIN, 'fleets');
	// Kept from before this Mac was connected: ask again now that it is.
	if (got?.available && (got.value as { code?: string }).code === 'not_paired') {
		r.plugins.forget(FLEET_PLUGIN);
		got = await r.plugins.builtinFleetValue(FLEET_PLUGIN, 'fleets');
	}
	if (!got) return paired;
	if (!got.available) return { ...paired, error: got.reason };
	const answer = got.value as { ok?: boolean; status?: number; value?: unknown; message?: string };
	// A gateway without fleets answers 404 (§6.14): the pages show the fleet document alone.
	if (!answer.ok)
		return answer.status === 404 ? paired : { ...paired, error: answer.message ?? null };
	const parsed = parseFleetsList(answer.value);
	if (!parsed)
		return { ...paired, error: 'Fleetyard’s answer is not one this Wheelhouse understands.' };
	const list = teamFleetsOf(parsed);
	const doc = (await localFleet().read())?.document ?? null;
	const current = chooseFleet(list.fleets, wanted, doc?.org.slug);
	// The fleet the captain selected, or none, is where this ship's events go (cloud/ship-events.ts).
	if (wanted && (wanted === NO_FLEET || current?.slug === wanted))
		void gse[SHIP_EVENTS]?.events.lookAt(wanted).catch(() => {});
	return { paired: true, list, error: null, current };
}

/** Forget the fleets kept, after the captain changed them, so the next look asks again. */
export async function forgetFleets(): Promise<void> {
	const r = await getRuntime();
	if (r.configured) r.plugins.forget(FLEET_PLUGIN);
}

/** One plugin's page, or null when Wheelhouse knows no such plugin. */
export async function currentPluginPage(id: string): Promise<PluginPageView | null> {
	const r = await getRuntime();
	return r.configured ? r.plugins.page(id) : null;
}

/**
 * Make one change the captain asked for on a plugin's page to the plugins
 * file, which Wheelhouse re-reads as it changes, and give the page as it now
 * stands; or why it was not made.
 */
export async function changePluginConfig(
	id: string,
	change: PluginChange
): Promise<{ ok: true; view: PluginPageView } | { ok: false; error: string }> {
	const r = await getRuntime();
	if (!r.configured) return { ok: false, error: r.error };
	const before = await r.plugins.page(id);
	if (!before) return { ok: false, error: `Wheelhouse has no plugin called ${id}.` };
	if (before.configError) return { ok: false, error: before.configError };
	const w = await changePlugin(path.dirname(r.pluginsFile.file), id, change);
	if (!w.ok) {
		console.warn(`Plugins file: ${w.error}`);
		return {
			ok: false,
			error: 'Wheelhouse could not save that to its plugins file, so nothing changed.'
		};
	}
	// Its providers read afresh with the new choice or settings, rather than after their ttl.
	r.plugins.forget(id);
	// Turning the review surface's plugin off (or on again) changes what the skill says.
	await r.skill.sync();
	return { ok: true, view: (await r.plugins.page(id))! };
}

/** Settings → Agent material: each skill, the worker block and the session context; null before setup. */
export async function currentMaterial(): Promise<MaterialView | null> {
	const r = await getRuntime();
	if (!r.configured) return null;
	return materialView(await serverMaterial(r.install, process.env, r.plugins), r.skill);
}

/** Turn one row of Settings → Agent material on or off, with anything it left alone to report. */
export async function changeMaterial(
	group: MaterialGroup,
	on: boolean
): Promise<
	{ ok: true; view: MaterialView; notes: string[] } | { ok: false; error: string; status: number }
> {
	const r = await getRuntime();
	if (!r.configured) return { ok: false, error: r.error, status: 409 };
	const c = await serverMaterial(r.install, process.env, r.plugins);
	if (!c.ctx.skillsRoot)
		return {
			ok: false,
			error: 'This Wheelhouse installs no agent material: only the packaged Wheelhouse does.',
			status: 409
		};
	const done = await setGroup(c, r.skill, group, on);
	if (!done.ok) return { ok: false, error: done.error, status: 409 };
	// Lines about copies left alone (edited by someone) are worth showing; the rest the row says.
	const notes = done.value.filter((l) => l.startsWith('Left '));
	return { ok: true, view: await materialView(c, r.skill), notes };
}

/**
 * The plugin that is the review surface now (lib/plugins/types.ts ROLES), or
 * null for the built-in. Each read also brings the skill up to date, so a
 * change made outside Wheelhouse's pages (the plugins file by hand, a project
 * the plugin was on for going away) reaches Firstmate too.
 */
export async function currentReviewSurface(): Promise<RoleProvider | null> {
	const r = await getRuntime();
	if (!r.configured) return null;
	void r.skill.sync().catch(() => {});
	return r.plugins.roleProvider('review.surface');
}

/**
 * Choose the plugin for a role (null for Wheelhouse's own built-in) in the
 * plugins file, which Wheelhouse re-reads as it changes, and reinstall the
 * skill that tells Firstmate about it; or say why not. A plugin must be
 * loaded, provide the role and be on to be chosen.
 */
export async function chooseRoleProvider(
	role: Role,
	id: string | null
): Promise<{ ok: true; roles: RoleView[] } | { ok: false; error: string; status: number }> {
	const r = await getRuntime();
	if (!r.configured) return { ok: false, error: r.error, status: 409 };
	const view = (await r.plugins.roles()).find((v) => v.role === role)!;
	if (id !== null) {
		const p = view.providers.find((x) => x.id === id);
		if (!p) {
			return {
				ok: false,
				error: `No plugin called ${id} that Wheelhouse has loaded can be the ${ROLE_WORDS[role].title.toLowerCase()}.`,
				status: 404
			};
		}
		if (!p.on) return { ok: false, error: `Turn ${p.name} on first.`, status: 409 };
	}
	const { error } = await r.pluginsFile.current();
	if (error) {
		return {
			ok: false,
			error:
				'Wheelhouse’s plugins file is not valid, so nothing can be changed here until it is fixed.',
			status: 409
		};
	}
	const w = await chooseRole(path.dirname(r.pluginsFile.file), role, id);
	if (!w.ok) {
		console.warn(`Plugins file: ${w.error}`);
		return {
			ok: false,
			error: 'Wheelhouse could not save that to its plugins file, so nothing changed.',
			status: 409
		};
	}
	await r.skill.sync();
	return { ok: true, roles: await r.plugins.roles() };
}

/**
 * A file of a loaded installed plugin's UI bundle: under the directory its
 * manifest's `ui` entry sits in, symlinks resolved; null when there is no such
 * plugin or file, or the path leaves that directory.
 */
export async function pluginUiFile(pluginId: string, rel: string): Promise<string | null> {
	const r = await getRuntime();
	const dir = r.configured ? r.plugins.uiDir(pluginId) : null;
	return dir ? uiFile(dir, rel) : null;
}

/** Where a loaded plugin's UI bundle is imported from, or null (Fleet → Comms draws Fleet's). */
export async function pluginUiUrl(pluginId: string): Promise<string | null> {
	const r = await getRuntime();
	return r.configured ? r.plugins.uiUrl(pluginId) : null;
}

/** The image file a loaded plugin's nav.page names as its menu icon, or null. */
export async function pluginIconFile(
	pluginId: string,
	contributionId: string
): Promise<string | null> {
	const r = await getRuntime();
	return r.configured ? r.plugins.iconFile(pluginId, contributionId) : null;
}

/**
 * A plugin's companion service for the fleet or one project: whether it is up,
 * and whether a Launch can start it. With `launch`, starts it (only when the
 * captain asked: the route that passes it is a session-token POST) and waits
 * until it answers. Null when the plugin declares no such service there.
 */
export async function pluginService(
	q: { plugin: string; service: string; project: string | null },
	launch = false
): Promise<ServiceView | null> {
	const r = await getRuntime();
	if (!r.configured) return null;
	return serviceView(r.plugins, r.services, q, launch);
}

async function serviceView(
	plugins: PluginRegistry,
	services: ServiceManager | null,
	q: { plugin: string; service: string; project: string | null },
	launch = false
): Promise<ServiceView | null> {
	const found = await plugins.service(q.plugin, q.service, q.project);
	if (!found) return null;
	const base = { schema: 'wheelhouse-service.v1' as const, ...q, title: found.title };
	const res = found.resolution;
	const hint = res.hint ?? null;
	if (!res.available) {
		return {
			...base,
			state: 'unavailable',
			url: null,
			reason: res.reason,
			launchable: false,
			hint
		};
	}
	if (!services) {
		return {
			...base,
			state: 'unavailable',
			url: res.spec.url,
			reason:
				'Wheelhouse’s state directory is inside the Firstmate home, so it starts no services.',
			launchable: false,
			hint
		};
	}
	const key = `${q.plugin}-${q.service}${q.project ? `-${q.project}` : ''}`;
	const status = launch
		? await services.launch(key, res.spec)
		: await services.status(key, res.spec);
	const reason = res.spec.binds !== 'loopback' && res.note ? res.note : status.reason;
	return { ...base, ...status, reason, launchable: launchable(res.spec, status), hint };
}

/** Plugin entries for several pages' worth of slots at once, keyed as the page asked. */
export async function loadSlots(keys: SlotKey[]): Promise<Record<SlotKey, SlotView>> {
	const views = await Promise.all(keys.map((k) => currentSlots(parseSlotKey(k))));
	return Object.fromEntries(keys.map((k, i) => [k, views[i]]));
}

/** Firstmate's session lock, from its own readiness script. */
async function lockState(adapter: FirstmateAdapter): Promise<LockState> {
	const r = await adapter.ready();
	if (!r.ok) return 'unknown';
	const { state, liveHarness } = r.value.lock;
	if (state === 'held') return liveHarness === false ? 'free' : 'held';
	return state === 'free' || state === 'stale' ? 'free' : 'unknown';
}

/** Start the Firstmate session at launch and say what happened in Wheelhouse's own output. */
async function startFirstmate(session: FirstmateSession): Promise<void> {
	try {
		const v = await session.ensure();
		if (v.state === 'ours') {
			console.log(
				`Firstmate:  running in ${session.backend.label} (${v.attach}); talk to it on the home page.${
					v.harness !== 'claude'
						? ` Using ${v.harness} in chat.`
						: v.skipPermissions
							? ''
							: ' Started without --dangerously-skip-permissions.'
				}`
			);
		} else {
			console.log(`Firstmate:  ${v.reason ?? v.state}`);
		}
	} catch (e) {
		console.warn(`Firstmate:  could not start the session: ${(e as Error).message}`);
	}
}

export function unavailableFirstmate(reason: string): FirstmateSessionView {
	return {
		schema: 'wheelhouse-firstmate-session.v1',
		state: 'unavailable',
		reason,
		canSend: false,
		attach: null,
		skipPermissions: true,
		picker: null,
		menu: null,
		busy: false
	};
}

/**
 * The folders the captain may read Markdown from (see server/files/docfile.ts):
 * the Firstmate home, Firstmate's code, and each live task's project and worktree.
 */
export async function currentFileRoots(): Promise<FileRoots | null> {
	const r = await getRuntime();
	if (!r.configured) return null;
	const { homeDir, firstmateDir } = r.install;
	return {
		home: homeDir,
		roots: usableRoots([homeDir, firstmateDir, ...r.collector.knownDirs()])
	};
}

export async function currentDecisions(): Promise<DecisionsView> {
	const r = await getRuntime();
	if (!r.configured)
		return { schema: 'wheelhouse-decisions.v1', available: false, reason: r.error, decisions: [] };
	return r.insights.decisionsView();
}

export async function currentTime(): Promise<TimeView> {
	const r = await getRuntime();
	if (!r.configured)
		return {
			schema: 'wheelhouse-time.v1',
			available: false,
			reason: r.error,
			tasks: [],
			notes: []
		};
	return r.insights.time();
}

export async function currentHeadroom(): Promise<HeadroomView> {
	const r = await getRuntime();
	if (!r.configured) {
		return {
			schema: 'wheelhouse-headroom.v1',
			providers: [],
			allowance: { state: 'unavailable', reason: r.error },
			usage: { available: false, reason: r.error },
			atRisk: null
		};
	}
	return r.insights.headroom();
}

const RAIL_DECISIONS = 30;

/** The rail's slice of the insights: recent decisions, today's time, and the allowance. */
export async function currentRailInsights(): Promise<RailInsights> {
	const [decisions, time, headroom] = await Promise.all([
		currentDecisions(),
		currentTime(),
		currentHeadroom()
	]);
	const midnight = new Date(new Date().toDateString()).getTime();
	return {
		schema: 'wheelhouse-rail-insights.v1',
		decisions: decisions.decisions.slice(0, RAIL_DECISIONS).map((d) => ({
			id: d.id,
			taskId: d.taskId,
			projectId: d.projectId,
			taskTitle: d.taskTitle,
			verdict: d.verdict,
			question: d.calls[0]?.question ?? '',
			decidedAt: d.decidedAt
		})),
		today: time.tasks
			.filter((t) => Date.parse(t.startedAt) >= midnight)
			.map((t) => ({ taskId: t.taskId, projectId: t.projectId, seconds: t.seconds })),
		allowance: headroom.allowance,
		atRisk: headroom.atRisk
	};
}

export function unavailableInbox(reason: string): InboxView {
	return { schema: 'wheelhouse-inbox.v1', available: false, reason, canAnswer: false, cards: [] };
}

/** The host templates pages show addresses on this computer at, from plugins that are on. */
export async function currentAddressRewrites(): Promise<string[]> {
	const r = await getRuntime();
	return r.configured ? r.plugins.addressRewrites() : [];
}

let hosted: HostedPreviews | null | undefined;

/**
 * Where the hosted dev environment Wheelhouse runs in serves the ports on
 * this computer (lib/hosted.ts), read from the server's environment once;
 * null when it runs in none. A configured pattern that cannot be used is
 * logged once.
 */
export function hostedPreviews(): HostedPreviews | null {
	if (hosted !== undefined) return hosted;
	const found = detectHosted(process.env);
	if (found.problem) console.warn(`Wheelhouse: ${found.problem}`);
	hosted = found.hosted;
	return hosted;
}

/** Whether the page that sent `request` frames previews through the preview proxy (proxiedFraming). */
export const framesThroughProxy = (request: Request): boolean =>
	proxiedFraming(request, hostedPreviews(), process.env);

/** The hosted environment's pattern with the ports that stay as they are; null when there is none. */
function hostedView(reserved: number[]): HostedView | null {
	const h = hostedPreviews();
	return h ? { ...h, reserved: [...new Set(reserved)] } : null;
}

/** Where the pages open addresses on this computer in a hosted dev environment; null outside one. */
export async function currentHostedPreviews(): Promise<HostedView | null> {
	if (!hostedPreviews()) return null;
	const r = await getRuntime();
	const own = Number(URL.parse(process.env.WHEELHOUSE_URL ?? '')?.port) || null;
	return hostedView(r.configured ? r.reservedPorts() : own ? [own] : []);
}

/** Per project, the plugin tab its pull requests open in for review (see lib/plugins/pullrequests.ts). */
export async function currentPullRequestTabs(): Promise<PullRequestTabs> {
	const r = await getRuntime();
	return r.configured ? r.plugins.pullRequestTabs() : {};
}

/** Every open question in one stack (see server/inbox). */
export async function currentInbox(): Promise<InboxView> {
	const r = await getRuntime();
	if (!r.configured) return unavailableInbox(r.error);
	return r.inbox.view();
}

/** A preview checked within this long still counts as one Wheelhouse shows. */
const PREVIEW_PORT_MS = 30 * 60_000;

/**
 * The loopback ports Wheelhouse reports as previews now: every task's
 * reported preview, every preview a page has checked lately (a second mate's
 * tasks included), the local end of every open forward and the MCP app
 * sandboxes, so a page that came through the relay can frame its apps, and
 * the port of every address on this computer Wheelhouse has shown (in the
 * chat, a task's notes, a decision card or the Documents pages), so each link
 * a page that came through the relay rewrites opens there too. Wheelhouse
 * Cloud's connector relays to these ports and no others; Wheelhouse's own
 * ports are never among the shown ones.
 */
export async function currentPreviewPorts(): Promise<number[]> {
	const ports = new Set(previewProber().recentPorts(PREVIEW_PORT_MS));
	const r = await getRuntime();
	if (r.configured) {
		for (const t of (await currentFleet()).tasks) {
			const target = t.preview ? loopbackPreview(t.preview.url) : null;
			if (!target?.ok) continue;
			const u = new URL(target.url);
			ports.add(Number(u.port || (u.protocol === 'https:' ? 443 : 80)));
		}
		for (const f of r.forwards.list()) if (f.port) ports.add(f.port);
		const reserved = new Set(r.reservedPorts());
		for (const p of await r.seen.ports()) if (!reserved.has(p)) ports.add(p);
		for (const p of r.sandbox.ports()) ports.add(p);
	}
	return [...ports].sort((a, b) => a - b);
}
