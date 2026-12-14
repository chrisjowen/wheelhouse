import { afterEach, describe, expect, it } from 'vitest';
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { openPglite } from '../src/db.js';
import { DAY, HOUR, Store } from '../src/store.js';
import { UsageMetrics } from '../src/usage-metrics.js';

const metricsInstances: UsageMetrics[] = [];

afterEach(async () => {
	await Promise.all(metricsInstances.splice(0).map((metrics) => metrics.shutdown()));
});

describe('usage metrics', () => {
	it('builds daily and weekly usage snapshots from aggregate-only queries', async () => {
		let now = 1_800_000_000_000;
		const db = await openPglite();
		try {
			const store = new Store(db, () => now);
			const older = await store.createUser('not exported', false);
			const olderSession = await store.createSession(older.id, '', '', { passkey: false });
			now += 8 * DAY;
			const recent = await store.createUser('also not exported', false);
			const recentSession = await store.createSession(recent.id, '', '', { passkey: false });

			await db.query('update sessions set last_seen_at = $2 where id = $1', [olderSession.session.id, now - 6 * DAY]);
			await db.query('update sessions set last_seen_at = $2 where id = $1', [recentSession.session.id, now - HOUR]);
			const deviceId = '00000000-0000-4000-8000-000000000001';
			await db.query(
				'insert into devices (id, user_id, public_key, fingerprint, name, paired_at) values ($1, $2, $3, $4, $5, $6)',
				[deviceId, recent.id, 'test-public-key', 'test-fingerprint', 'not exported', now]
			);
			await store.createRelaySession({ userId: recent.id, deviceId, controlSession: recentSession.session, ip: '', userAgent: '' });

			expect(await store.usageSnapshot()).toEqual({
				usersTotal: 2,
				signupsLast24Hours: 1,
				activeUsersDaily: 1,
				activeUsersWeekly: 2,
				pairedRemotes: 1,
				activeRelaySessions: 1
			});
		} finally {
			await db.close();
		}
	});

	it('exports fleet totals and event counters without identity attributes', async () => {
		const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
		const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
		const usage = new UsageMetrics({ reader });
		metricsInstances.push(usage);
		usage.bind(
			{
				usageSnapshot: async () => ({
					usersTotal: 12,
					signupsLast24Hours: 2,
					activeUsersDaily: 4,
					activeUsersWeekly: 8,
					pairedRemotes: 7,
					activeRelaySessions: 3
				})
			} as never,
			{
				links: new Map([
					['online', { serves: true }],
					['connected-only', { serves: false }]
				])
			} as never
		);
		usage.signup();
		usage.remotePaired();
		usage.relaySessionOpened();
		usage.relayBytesIn(1024);
		usage.relayBytesOut(2048);
		await usage.forceFlush();

		const collected = exporter.getMetrics().flatMap(({ scopeMetrics }) => scopeMetrics.flatMap(({ metrics }) => metrics));
		const points = new Map(collected.map((metric) => [metric.descriptor.name, metric.dataPoints[0]]));
		expect(points.get('fleetyard.users.total')?.value).toBe(12);
		expect(points.get('fleetyard.signups.last_24h')?.value).toBe(2);
		expect(points.get('fleetyard.users.active.daily')?.value).toBe(4);
		expect(points.get('fleetyard.users.active.weekly')?.value).toBe(8);
		expect(points.get('fleetyard.remotes.paired')?.value).toBe(7);
		expect(points.get('fleetyard.remotes.online')?.value).toBe(1);
		expect(points.get('fleetyard.connections.online')?.value).toBe(2);
		expect(points.get('fleetyard.sessions.active')?.value).toBe(3);
		expect(points.get('fleetyard.signups')?.value).toBe(1);
		expect(points.get('fleetyard.remotes.pairings')?.value).toBe(1);
		expect(points.get('fleetyard.sessions.opened')?.value).toBe(1);
		expect(points.get('fleetyard.relay.traffic.in')?.value).toBe(1024);
		expect(points.get('fleetyard.relay.traffic.out')?.value).toBe(2048);
		for (const point of points.values()) expect(point?.attributes).toEqual({});
	});
});
