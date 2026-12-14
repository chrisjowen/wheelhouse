// Fleetyard's hosted-provider specialization of the versioned TargetProvisioner SPI. Its hosted
// input carries product setup and ownership data; the generic Gateway contract knows only the
// type-parameterized target lifecycle. `local` stands a machine in on this computer, for development;
// `aws` (aws.ts) runs it on EC2.
import type { PinnedPasskey } from '../protocol.js';
import type { AwsInstanceIdentity, AwsInstanceIdentityProof } from './aws-identity.js';
import type { TargetProvisioner } from '../gateway/spi.js';
import type { SetupAnswers } from './agents.js';
import type { Crew, Size } from './catalog.js';

/** An instance's lifecycle, as EC2 names it. */
export type InstanceState = 'pending' | 'running' | 'stopping' | 'stopped' | 'shutting-down' | 'terminated';

export interface InstanceSpec {
	/** The hosted machine's id: tag the instance with it. */
	machineId: string;
	userId: string;
	name: string;
	size: Size;
	region: string;
	/** What runs on it: its own Firstmate, or only second mates of an existing one (a room). */
	crew?: Crew;
	/** The one-time provisioning token a real machine pairs itself with (protocol.md §3.6). */
	token: string;
	/** Its Wheelhouse's setup answers (agents.ts): the agent and who pays, never a key. */
	answers: SetupAnswers | null;
	/**
	 * The owner's passkeys its connector pins from first boot (protocol.md §3.6): it serves only
	 * sessions, and takes only mate lists, one of them signed.
	 */
	pins: PinnedPasskey[];
}

export interface Provisioner extends TargetProvisioner<InstanceSpec, string, InstanceState> {
	/** Stored with each machine, so one made by another provisioner is never sent here. */
	readonly kind: string;
	/** About how long a new instance takes to come up, and a stopped one to start again. */
	readonly expected: { createMs: number; startMs: number };
	/** Starts a new instance and returns its id. It comes up in `pending`. */
	create(spec: InstanceSpec, idempotencyKey?: string): Promise<string>;
	start(instanceId: string): Promise<void>;
	stop(instanceId: string): Promise<void>;
	/** Whether the instance was launched able to hibernate; a provider without hibernation leaves this out. */
	canHibernate?(instanceId: string): Promise<boolean>;
	/**
	 * Hibernates the instance: its memory goes to its disk and it stops, and the next start resumes it
	 * where it left off. The provider reports it `stopped`, as after a plain stop.
	 */
	hibernate?(instanceId: string): Promise<void>;
	/** Deletes the instance and its disk. */
	destroy(instanceId: string): Promise<void>;
	/** The instance's state now, or undefined when the provider has no such instance. */
	state(instanceId: string): Promise<InstanceState | undefined>;
	/** Verifies provider-signed first-boot identity for AWS targets; absent on non-AWS development adapters. */
	verifyIdentity?(proof: AwsInstanceIdentityProof, instanceId: string): AwsInstanceIdentity | undefined;
}
