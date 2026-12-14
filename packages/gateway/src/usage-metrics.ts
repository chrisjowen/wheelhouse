import { metrics, type ObservableGauge } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { MeterProvider, PeriodicExportingMetricReader, type IMetricReader } from '@opentelemetry/sdk-metrics';
import type { Hub } from './relay/hub.js';
import type { Store } from './store.js';

const METER_NAME = 'fleetyard-usage';
const EXPORT_INTERVAL_MS = 15_000;

export interface UsageMetricsOptions {
	endpoint?: string;
	/** A reader seam for deterministic tests; production uses the configured OTLP/HTTP endpoint. */
	reader?: IMetricReader;
}

/** Fleet-level aggregates only. No identity, address, token, request or payload attributes are recorded. */
export class UsageMetrics {
	private readonly provider?: MeterProvider;
	private readonly signups;
	private readonly pairings;
	private readonly relaySessions;
	private readonly relayBytesInCounter;
	private readonly relayBytesOutCounter;
	private readonly observableGauges: ObservableGauge[];
	private observationsBound = false;

	constructor(options: UsageMetricsOptions = {}) {
		const endpoint = options.endpoint ?? process.env.WHC_OTEL_EXPORTER_OTLP_ENDPOINT;
		const reader = options.reader ?? (endpoint
			? new PeriodicExportingMetricReader({
				exporter: new OTLPMetricExporter({ url: endpoint }),
				exportIntervalMillis: EXPORT_INTERVAL_MS,
				exportTimeoutMillis: 10_000
			})
			: undefined);
		this.provider = reader ? new MeterProvider({ readers: [reader] }) : undefined;
		const meter = this.provider?.getMeter(METER_NAME) ?? metrics.getMeter(METER_NAME);

		this.signups = meter.createCounter('fleetyard.signups', {
			description: 'Accounts created since this gateway process started.',
			unit: '1'
		});
		this.pairings = meter.createCounter('fleetyard.remotes.pairings', {
			description: 'Successful remote pairings since this gateway process started.',
			unit: '1'
		});
		this.relaySessions = meter.createCounter('fleetyard.sessions.opened', {
			description: 'Relay sessions opened since this gateway process started.',
			unit: '1'
		});
		this.relayBytesInCounter = meter.createCounter('fleetyard.relay.traffic.in', {
			description: 'Bytes received from clients through the relay.',
			unit: 'By'
		});
		this.relayBytesOutCounter = meter.createCounter('fleetyard.relay.traffic.out', {
			description: 'Bytes sent to clients through the relay.',
			unit: 'By'
		});

		this.observableGauges = [
			meter.createObservableGauge('fleetyard.users.total', { description: 'Total user accounts.' }),
			meter.createObservableGauge('fleetyard.signups.last_24h', { description: 'Accounts created in the last 24 hours.' }),
			meter.createObservableGauge('fleetyard.users.active.daily', { description: 'Distinct users with activity in the last 24 hours.' }),
			meter.createObservableGauge('fleetyard.users.active.weekly', { description: 'Distinct users with activity in the last seven days.' }),
			meter.createObservableGauge('fleetyard.remotes.paired', { description: 'Currently paired, non-revoked remotes.' }),
			meter.createObservableGauge('fleetyard.remotes.online', { description: 'Paired remotes currently online and serving remote streams.' }),
			meter.createObservableGauge('fleetyard.connections.online', { description: 'Connected remote sockets, including sockets not serving remotes.' }),
			meter.createObservableGauge('fleetyard.sessions.active', { description: 'Currently active relay sessions.' })
		];
	}

	bind(store: Pick<Store, 'usageSnapshot'>, hub: Pick<Hub, 'links'>): void {
		if (this.observationsBound) return;
		this.observationsBound = true;
		const [usersTotal, signupsLast24Hours, activeUsersDaily, activeUsersWeekly, pairedRemotes, remotesOnline, connectionsOnline, sessionsActive] = this.observableGauges;
		this.provider?.getMeter(METER_NAME).addBatchObservableCallback(async (result) => {
			let snapshot;
			try {
				snapshot = await store.usageSnapshot();
			} catch {
				return;
			}
			result.observe(usersTotal!, snapshot.usersTotal);
			result.observe(signupsLast24Hours!, snapshot.signupsLast24Hours);
			result.observe(activeUsersDaily!, snapshot.activeUsersDaily);
			result.observe(activeUsersWeekly!, snapshot.activeUsersWeekly);
			result.observe(pairedRemotes!, snapshot.pairedRemotes);
			result.observe(remotesOnline!, [...hub.links.values()].filter((link) => link.serves).length);
			result.observe(connectionsOnline!, hub.links.size);
			result.observe(sessionsActive!, snapshot.activeRelaySessions);
		}, this.observableGauges);
	}

	signup(): void {
		this.signups.add(1);
	}

	remotePaired(): void {
		this.pairings.add(1);
	}

	relaySessionOpened(): void {
		this.relaySessions.add(1);
	}

	relayBytesIn(bytes: number): void {
		if (bytes > 0) this.relayBytesInCounter.add(bytes);
	}

	relayBytesOut(bytes: number): void {
		if (bytes > 0) this.relayBytesOutCounter.add(bytes);
	}

	async forceFlush(): Promise<void> {
		await this.provider?.forceFlush();
	}

	async shutdown(): Promise<void> {
		await this.provider?.shutdown();
	}
}
