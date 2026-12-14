// The gateway's web control-plane composition: the Gateway runtime owns transport while this
// layer attaches the control pages, GitHub sign-in, hosted-machine product behavior and an
// optional managed-site overlay.
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CloudPolicies } from './cloud-policy.js';
import type { Config } from './config.js';
import { controlOrigin, hooksOrigin, machineOrigin } from './config.js';
import { Comms } from './comms/comms.js';
import { seedCommsDemo } from './comms/demo.js';
import { CommsWire } from './comms/wire.js';
import { Control, type SsoProvider } from './control/control.js';
import { shipStatusOn } from './control/firstmates.js';
import { FeatureSwitches } from './control/features.js';
import type { ManagedSite } from './control/managed-site.js';
import { Entitlements, gatewayOffers } from './entitlements/service.js';
import { Capture } from './events/capture.js';
import { seedEventsDemo } from './events/demo.js';
import { EventStore, SecretBox } from './events/sources.js';
import { Fleet } from './fleet.js';
import { FleetsApi } from './fleets-api.js';
import { Notifications } from './notify/notifications.js';
import { Github } from './github.js';
import { Knowledge } from './knowledge.js';
import { Oidc } from './oidc.js';
import { createMailer, type Mailer } from './mail.js';
import { AwsProvisioner } from './hosted/aws.js';
import { Hosted } from './hosted/hosted.js';
import { LocalProvisioner, StandIns } from './hosted/local.js';
import type { Provisioner } from './hosted/provisioner.js';
import { MateLink } from './matelink.js';
import { PortalApi } from './portal-api.js';
import { createGatewayRuntime, type GatewayRuntime, type GatewayRuntimeOptions } from './gateway/runtime.js';
import { GATEWAY_SPI_VERSION } from './gateway/spi.js';
import { handleHostedUpgrade } from './hosted/upgrade.js';
import { seedDemo, seedV1Demo, type Demo } from './teams/demo.js';
import { DocketCloud } from './teams/docket.js';
import { LocalDocket } from './teams/docket-local.js';
import { Reviews } from './teams/review-board.js';
import { Fleets } from './teams/fleets.js';
import { Teams } from './teams/service.js';
import type { UsageMetrics } from './usage-metrics.js';

export { clientIp } from './gateway/runtime.js';

export interface Gateway extends GatewayRuntime {
	control: Control;
	hosted: Hosted;
	entitlements: Entitlements;
	fleet: Fleet;
	mateLink: MateLink;
	teams: Teams;
	/** Fleets first: the fleets someone is in, making one, and its people (docs/design.md, "Fleets"). */
	fleets: Fleets;
	reviews: Reviews;
	/** What a fleet's people post to each other (docs/design.md, "Fleet comms"). */
	comms: Comms;
	/** Fleet comms on each Wheelhouse's connector socket (protocol.md §6.15). */
	commsWire: CommsWire;
	/** Fleet notifications: cards for a fleet's people from its events, rules and members (docs/notifications.md). */
	notify: Notifications;
	/** Ships' knowledge access: their teams' Docket as an MCP server through this gateway (protocol.md §6.13). */
	knowledge: Knowledge;
	/** The stand-in Docket, with WHC_DOCKET=local. */
	localDocket?: LocalDocket;
	/** The demo people and team, with WHC_DEMO=1. */
	demo?: Demo;
	/** Event sources and the capture host, with WHC_HOOKS_HOST (docs/events.md). */
	events?: Events;
}

export interface Events {
	store: EventStore;
	capture: Capture;
	/** The capture host's origin, which every fleet's capture address is under. */
	origin: string;
}

export interface GatewayOptions extends Pick<GatewayRuntimeOptions, 'db' | 'heartbeatMs' | 'protocol' | 'sealedOrigin' | 'certificateAuthority'> {
	managedSite?: ManagedSite;
	/** Overrides the packaged connector artifact in upgrade-endpoint tests. */
	hostedUpgradeArtifact?: Uint8Array;
	/** Overrides the connector content fingerprint in upgrade-endpoint tests. */
	hostedUpgradeFingerprint?: string;
	/** How local stand-ins resolve the gateway's host, for tests. */
	localLookup?: http.RequestOptions['lookup'];
	/** Overrides the configured provider, for tests. */
	provisioner?: Provisioner;
	/** Overrides Google's issuer, for tests against a stand-in provider. */
	googleIssuer?: string;
	/** Overrides how mail is sent, for tests. */
	mailer?: Mailer;
}

export async function createGateway(config: Config, opts: GatewayOptions = {}): Promise<Gateway> {
	if (opts.managedSite && config.deploymentMode !== 'managed') throw new Error('The managed site requires WHC_DEPLOYMENT_MODE=managed');
	let hosted!: Hosted;
	let fleet!: Fleet;
	let portalApi!: PortalApi;
	let fleetsApi!: FleetsApi;
	let knowledge!: Knowledge;
	let mateLink!: MateLink;
	let control!: Control;
	let comms!: Comms;
	let commsWire: CommsWire | undefined;
	let notify: Notifications | undefined;
	let events: Events | undefined;
	let localDocket: LocalDocket | undefined;
	// OpenTelemetry loads only for a gateway that exports metrics (WHC_OTEL_EXPORTER_OTLP_ENDPOINT).
	const usageMetrics: UsageMetrics | undefined = process.env.WHC_OTEL_EXPORTER_OTLP_ENDPOINT
		? new (await import('./usage-metrics.js')).UsageMetrics()
		: undefined;
	const github = config.github ? new Github(config.github, `${controlOrigin(config)}/auth/github/callback`) : undefined;
	// Every OpenID Connect provider set up, Google first, each at its own callback.
	const sso: SsoProvider[] = [];
	if (config.google) sso.push({ id: 'google', oidc: new Oidc(opts.googleIssuer ? { ...config.google, issuer: opts.googleIssuer, issuerAliases: [] } : config.google, `${controlOrigin(config)}/auth/google/callback`) });
	if (config.oidc) sso.push({ id: 'oidc', oidc: new Oidc(config.oidc, `${controlOrigin(config)}/auth/oidc/callback`) });
	const mailer = opts.mailer ?? (config.mail ? createMailer(config.mail) : undefined);
	const provisioner =
		opts.provisioner ??
		(config.provisioner === 'local'
			? new LocalProvisioner()
			: config.provisioner === 'aws'
				? new AwsProvisioner(config.hosted!, controlOrigin(config))
				: undefined);
	const runtime = await createGatewayRuntime(config, {
		db: opts.db,
		heartbeatMs: opts.heartbeatMs,
		protocol: opts.protocol,
		// With origin certificates, the listener browsers reach machines' own origins through (deploy.md, "Machine origins").
		sealedOrigin: opts.sealedOrigin ?? (config.sealedOrigin && { host: config.sealedOrigin.host, port: config.sealedOrigin.port, proxyProtocol: config.sealedOrigin.proxyProtocol }),
		certificateAuthority: opts.certificateAuthority,
		usageMetrics,
		modules: [
			{
				id: 'second-mate-ssh-tunnel',
				spiVersion: GATEWAY_SPI_VERSION,
				state: 'ready',
				description: 'Passkey-authorized SSH streams over the Fleetyard hosted-machine adapter.'
			}
		],
		handlers: {
			allowSealedRelay: async (userId) => {
				const features = await entitlements.personal(userId);
				return features.remotes.on && features['remotes.sealed'].on;
			},
			onDeviceStatus: (deviceId, online) => {
				void hosted.recordAvailability(deviceId, online).catch((err) => console.error('hosted: reachability event:', (err as Error).message));
				if (online) void hosted.deviceOnline(deviceId).catch((err) => console.error('hosted: GitHub credentials:', (err as Error).message));
				// Its owner may be around or away to their fleets now (docs/design.md, "Fleet comms").
				void comms?.deviceStatus(deviceId).catch((err) => console.error('comms: presence:', (err as Error).message));
			},
			onDeviceRevoked: async (deviceId, userId) => {
				await mateLink.deviceRevoked(deviceId, userId);
				await knowledge.deviceRevoked(deviceId);
			},
			handleRequest: async (req, res, ip, path) => {
				if (await handleHostedUpgrade(req, res, path, opts.hostedUpgradeArtifact, undefined, opts.hostedUpgradeFingerprint, undefined, config.wheelhouseRelease)) return true;
				if (path === '/v1/machines') await mateLink.handle(req, res, ip);
				else if (path === '/v1/fleet') await fleet.handle(req, res);
				else if (path === '/v1/portal' || path.startsWith('/v1/portal/')) await portalApi.handle(req, res, ip);
				else if (path === '/v1/fleets' || path.startsWith('/v1/fleets/')) await fleetsApi.handle(req, res, ip);
				else if (path.startsWith('/v1/knowledge/')) await knowledge.handle(req, res, ip);
				else await control.handle(req, res, ip);
				return true;
			},
			handleHooks: config.hooks ? async (req, res, _ip, path) => events!.capture.handle(req, res, path) : undefined,
			handleUpgrade: async (req, socket, head, ip, path) => {
				if (path === '/v1/dial') {
					if (!runtime.modules.isEnabled('second-mate-ssh-tunnel')) return false;
					mateLink.handleUpgrade(req, socket, head, ip);
					return true;
				}
				return control.handleUpgrade(req, socket, head, path);
			},
			sweep: () => {
				control.access.sweep();
				control.signups.sweep();
				control.passwords?.sweep();
				control.emailLinks?.sweep();
				mateLink.sweep();
				fleet.sweep();
				portalApi.sweep();
				fleetsApi.sweep();
				knowledge.sweep();
				events?.capture.sweep();
				commsWire?.sweep();
				void comms?.store.sweep((orgId) => comms.retention.kept(orgId)).catch((err) => console.error('comms: sweep:', (err as Error).message));
				void notify?.sweep().catch((err) => console.error('notify: sweep:', (err as Error).message));
				void events?.store.sweep((orgId) => entitlements.of(orgId, { ignoreSuspension: true }).then((e) => e.events.limits.retention_days)).catch((err) => console.error('events: sweep:', (err as Error).message));
			},
			sweepHosted: async (meter) => hosted.sweep(meter),
			provisionHostedMachine: (token, device, proof) => hosted.provision(token, device, proof),
			pairingRefused: (userId) => control.pairingRefused(userId),
			pairedWithKey: (device, ip) => control.pairedWithKey(device, ip),
			onListen: () => void hosted.sweep().catch(() => {}),
			close: async () => {
				await hosted.close().catch(() => {});
				mateLink.close();
				comms?.presence.close();
				await comms?.bus.close().catch(() => {});
				control?.closeLive();
				await localDocket?.close();
			}
		}
	});
	usageMetrics?.bind(runtime.store, runtime.hub);
	// Fleets (docs/design.md): every user's personal one, and org_id on rows from before.
	await runtime.store.backfillOrgs();
	await runtime.store.backfillAdminMachines();
	const entitlements = new Entitlements(runtime.store, {
		...gatewayOffers({ provisioner, docket: !!config.docket, remoteAccess: runtime.modules.isEnabled('remote-access'), sealedRelay: runtime.hub.protocol >= 3, hooks: !!config.hooks }),
		hostedRegion: config.hosted?.region
	}, config.deploymentMode);
	fleet = new Fleet(runtime.store, runtime.hub, entitlements, {
		url: controlOrigin(config),
		modules: () => runtime.modules.list().filter((m) => m.enabled).map((m) => m.id)
	});
	const standIns =
		provisioner?.kind === 'local'
			? new StandIns({
					gateway: controlOrigin(config),
					register: async (machineId, publicKey) => {
						const m = (await runtime.store.getHosted(machineId))!;
						const device = await runtime.store.addHostedDevice(m.user_id, m.name, publicKey, 'Local stand-in');
						await hosted.linkDevice(machineId, device.id);
						return { deviceId: device.id, pins: await hosted.ownerPins(m.user_id) };
					},
					lookup: opts.localLookup
				})
			: undefined;
	hosted = new Hosted(
		runtime.store,
		runtime.hub,
		provisioner,
		entitlements,
		standIns,
		{
			deviceGone: async (deviceId) => {
				try {
					for (const serial of await runtime.mtlsAuthority?.revokeDevice(deviceId) ?? []) runtime.revokeMtls(serial);
				} finally {
					await runtime.relay.endSessions({ deviceId }, 'device_revoked');
				}
			},
			openWorkerEndpoints: (machineId) => [...mateLink.dials.values()].filter((dial) => dial.machine.id === machineId).length
		},
		github,
		config.hosted?.region,
		config.hostedLimits
	);
	mateLink = new MateLink(runtime.store, runtime.hub, hosted, entitlements, controlOrigin(config));

	// Teams and their Docket (docs/teams.md): Docket Cloud, or a stand-in on this computer.
	const db = runtime.store.db;
	let teams: Teams;
	if (config.docket === 'local') {
		localDocket = new LocalDocket();
		await localDocket.listen();
		teams = new Teams(db, new DocketCloud({ url: localDocket.url, org: localDocket.org, masterKey: localDocket.masterKey }), localDocket.masterKey);
	} else if (config.docket) {
		teams = new Teams(db, new DocketCloud(config.docket), config.docket.masterKey);
	} else teams = new Teams(db);
	for (const d of await teams.backfillCompanies()) {
		console.log(`teams: took the public email domain ${d.domain} off company ${d.companyId}`);
		await runtime.store.audit('company.domain.dropped', { detail: { company: d.companyId, domain: d.domain, why: 'public_email_provider' } });
	}
	// Machines as grants (docs/design.md): every machine from before them keeps the fleets it served.
	const granted = await runtime.store.grants.backfill();
	if (granted) console.log(`fleets: decided the fleet grants of ${granted} machine${granted === 1 ? '' : 's'} from before them`);
	const reviews = new Reviews(db, teams);
	portalApi = new PortalApi(runtime.store, teams, reviews, entitlements, controlOrigin(config));
	fleetsApi = new FleetsApi(runtime.store, teams, entitlements, controlOrigin(config), config.rpName, mailer, shipStatusOn(runtime.hub), (user) => !user.is_admin && config.comingSoon.has('teams'));
	knowledge = new Knowledge(runtime.store, runtime.hub, teams, entitlements, controlOrigin(config));
	const fleetsOf = new Fleets(db, teams);
	comms = new Comms(db, fleetsOf, entitlements, () => runtime.store.now(), (deviceId) => !!runtime.hub.connected(deviceId));
	commsWire = new CommsWire(comms, runtime.hub, runtime.store.grants, fleetsOf, entitlements);
	fleetsApi.comms = comms;
	// Notifications come of what the fleet hears: its ships' events and verdicts here, its sources' deliveries below.
	notify = new Notifications(db, fleetsOf, comms, () => runtime.store.now());
	const notifications = notify;
	comms.onEvent = (e) => void notifications.fromComms(e);
	commsWire.notify = notify;
	fleetsApi.notify = notify;
	if (config.console === 'v1') {
		const switches = new FeatureSwitches(db);
		fleetsApi.knowledgeSwitch = async (userId) => (await switches.for(userId)).knowledge;
	}
	// Answers saved as knowledge go to a fleet's home team's Docket the way a crew files facts.
	comms.docket = teams;
	comms.origin = controlOrigin(config);
	// A fleet's review topic follows its PR however the request changes (docs/design.md, "Fleet comms").
	reviews.store.onPr = (review) => comms.mirror(review);
	const demo = config.demo && localDocket ? await seedDemo(runtime.store, teams, reviews, localDocket, entitlements, controlOrigin(config)) : undefined;
	if (demo) await seedCommsDemo(comms.store, entitlements, demo, teams);
	if (demo && config.console === 'v1') await seedV1Demo(runtime.store, demo);
	// Joins and leaves land in the fleet's crew room from here on; the demo's history has its own.
	teams.store.onFleetMember = async (orgId, userId, change, by) => {
		// Someone who left takes none of the fleet's notifications with them.
		if (change === 'left') await notifications.store.leave(orgId, userId);
		await comms.member(orgId, userId, change, by);
	};
	// On Postgres, the bus carries comms between gateway replicas (LISTEN/NOTIFY).
	await comms.bus.start();
	if (config.hooks) {
		const store = new EventStore(runtime.store.db, new SecretBox(config.hooks.sealKey), () => runtime.store.now());
		events = { store, capture: new Capture(store, entitlements), origin: hooksOrigin(config)! };
		events.capture.router = notify;
		if (demo) await seedEventsDemo(events.store, entitlements, demo);
	}
	// Cloud machines and events for Wheelhouse's Fleet plugin (protocol.md §6.14), and each fleet's own cloud cap.
	fleetsApi.hosted = hosted;
	fleetsApi.events = events?.store;
	const policies = new CloudPolicies(runtime.store.db, () => runtime.store.now());
	hosted.policyCaps = () => policies.caps();

	// Where Open sends browsers for machines with sealed origins: the port in front of the TLS
	// listener, or, for a listener a test or local preview started, its own (protocol.md §12.1).
	const tlsRouter = runtime.tlsRouter;
	const machinePort = () => config.sealedOrigin?.publicPort ?? (tlsRouter?.server.address() as AddressInfo | null)?.port ?? 443;
	const machineOrigins = tlsRouter && {
		origin: (label: string) => machineOrigin(config, label, machinePort()),
		source: `https://*.m.${config.controlHost}${config.sealedOrigin ? (config.sealedOrigin.publicPort === 443 ? '' : `:${config.sealedOrigin.publicPort}`) : ':*'}`
	};
	control = new Control(config, runtime.store, runtime.hub, runtime.relay, hosted, entitlements, github, mateLink, runtime.mtlsAuthority, runtime.revokeMtls, teams, reviews, demo, opts.managedSite, sso, machineOrigins, mailer, knowledge.access, events, usageMetrics);
	control.useComms(comms);
	control.useNotify(notify, events);

	return { ...runtime, control, hosted, entitlements, fleet, mateLink, teams, fleets: control.fleets!, reviews, comms, commsWire, notify, knowledge, localDocket, demo, events };
}
