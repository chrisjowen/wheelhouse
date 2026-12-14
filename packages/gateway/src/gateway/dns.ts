// DNS writers for the DNS-01 challenges of machine origin certificates (protocol.md §12.2). Each
// one writes only `_acme-challenge.<label>.m.<GATEWAY host>` TXT records, and refuses any other name,
// so the credentials it holds can be scoped to those records alone.
import type { ChangeResourceRecordSetsCommand, GetChangeCommand } from '@aws-sdk/client-route-53';
import type { DnsAdapter } from './acme.js';

/** The challenge record name of one machine label under `machineDomain`, or undefined for any other name. */
export function challengeLabel(machineDomain: string, name: string): string | undefined {
	const m = /^_acme-challenge\.([a-z2-7]{20})\.(.+)$/.exec(name);
	return m && m[2] === machineDomain ? m[1] : undefined;
}

/** Refuses any name but a machine's challenge record under `machineDomain` (`m.<GATEWAY host>`). */
export function scopedDns(machineDomain: string, inner: DnsAdapter): DnsAdapter {
	const check = (name: string) => {
		if (!challengeLabel(machineDomain, name)) throw new Error(`refusing to write DNS outside the machine domain: ${name}`);
	};
	return {
		present: async (name, values) => {
			check(name);
			await inner.present(name, values);
		},
		cleanup: async (name, values) => {
			check(name);
			await inner.cleanup(name, values);
		}
	};
}

/** An in-memory DNS: for tests, and to see what an issuer would write. */
export class MemoryDns implements DnsAdapter {
	readonly records = new Map<string, string[]>();
	/** Every write, in order. */
	readonly log: { op: 'present' | 'cleanup'; name: string; values: string[] }[] = [];

	async present(name: string, values: string[]): Promise<void> {
		this.log.push({ op: 'present', name, values });
		this.records.set(name, [...values]);
	}

	async cleanup(name: string, values: string[]): Promise<void> {
		this.log.push({ op: 'cleanup', name, values });
		this.records.delete(name);
	}
}

/** The part of the Route 53 client the adapter uses; tests pass a fake. */
export interface Route53Like {
	send(command: ChangeResourceRecordSetsCommand | GetChangeCommand): Promise<{ ChangeInfo?: { Id?: string; Status?: string } }>;
}

/**
 * Route 53. Give it a role whose policy allows `route53:ChangeResourceRecordSets` on the zone only for
 * TXT records named `_acme-challenge.*.m.<GATEWAY host>` (the `route53:ChangeResourceRecordSetsNormalizedRecordNames`
 * condition key), and `route53:GetChange`.
 */
export class Route53Dns implements DnsAdapter {
	constructor(
		private readonly zoneId: string,
		private client?: Route53Like,
		private readonly o: { ttl?: number; pollMs?: number; timeoutMs?: number } = {}
	) {}

	async present(name: string, values: string[]): Promise<void> {
		await this.change('UPSERT', name, values, true);
	}

	async cleanup(name: string, values: string[]): Promise<void> {
		try {
			await this.change('DELETE', name, values, false);
		} catch (err) {
			// Already gone: nothing to remove.
			if ((err as { name?: string }).name !== 'InvalidChangeBatch') throw err;
		}
	}

	private async change(action: 'UPSERT' | 'DELETE', name: string, values: string[], wait: boolean): Promise<void> {
		// The AWS SDK loads only here, so a gateway that issues no origin certificates never needs it.
		const { ChangeResourceRecordSetsCommand, GetChangeCommand, Route53Client } = await import('@aws-sdk/client-route-53');
		const client = (this.client ??= new Route53Client({}) as unknown as Route53Like);
		const out = await client.send(
			new ChangeResourceRecordSetsCommand({
				HostedZoneId: this.zoneId,
				ChangeBatch: {
					Comment: 'wheelhouse machine origin certificate (DNS-01)',
					Changes: [{ Action: action, ResourceRecordSet: { Name: name, Type: 'TXT', TTL: this.o.ttl ?? 60, ResourceRecords: values.map((v) => ({ Value: `"${v}"` })) } }]
				}
			})
		);
		if (!wait) return;
		const id = out.ChangeInfo?.Id;
		const until = Date.now() + (this.o.timeoutMs ?? 2 * 60_000);
		for (let status = out.ChangeInfo?.Status; status !== 'INSYNC'; ) {
			if (!id || Date.now() > until) throw new Error('Route 53 did not apply the challenge record in time');
			await new Promise((r) => setTimeout(r, this.o.pollMs ?? 2000));
			status = (await client.send(new GetChangeCommand({ Id: id }))).ChangeInfo?.Status;
		}
	}
}
