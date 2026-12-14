// Hosted machines on EC2, through the provisioner role only (deploy/hosted/aws/provisioner-policy.json):
// it can create resources only with the tag wh-managed=true and act only on resources that carry it.
//
// Each machine is one instance in the default VPC behind a shared security group with no inbound
// rules: its connector dials out to the gateway, so nothing needs to reach it. IMDSv2 only, no
// instance role, no SSH key unless WHC_HOSTED_SSH_KEY names one for debugging. Its root disk is
// encrypted, and on a type that can hibernate it is launched able to, with room on that disk for its
// memory (docs/hosted.md, "Stopping when idle").
import type { HostedConfig } from '../config.js';
import type { PinnedPasskey } from '../protocol.js';
import { answersJson, type SetupAnswers } from './agents.js';
import { verifyAwsInstanceIdentity, type AwsInstanceIdentityProof } from './aws-identity.js';
import { SIZES, type Crew, type Size } from './catalog.js';
import type { InstanceSpec, InstanceState, Provisioner } from './provisioner.js';

const MANAGED = { Key: 'wh-managed', Value: 'true' };
const SECURITY_GROUP = 'wh-hosted-machines';

/**
 * x86 burstable types, because the golden image is amd64 (the stack was tested there). Arm (t4g,
 * c7g) is cheaper per size but needs an arm64 image and a check of node-pty's arm64 build first.
 * Each has at least the vCPUs and memory the catalogue shows for its size.
 */
export const INSTANCE_TYPES: Record<Size, string> = { small: 't3.medium', medium: 't3.xlarge', large: 't3.2xlarge' };

/** A Linux instance with this much memory or more can't hibernate (EC2's hibernation prerequisites). */
const HIBERNATE_MEMORY_LIMIT_MIB = 150 * 1024;

/** What EC2 says about an instance type, as far as hibernation needs it (DescribeInstanceTypes). */
export interface TypeInfo {
	HibernationSupported?: boolean;
	MemoryInfo?: { SizeInMiB?: number };
}

/**
 * A new instance's root disk: the catalogue's size, and whether it is launched able to hibernate. One
 * that can gets room on top for its memory, which hibernation writes to that disk, so the disk the
 * catalogue shows stays free. A type that can't (or one EC2 says nothing about) gets neither, and its
 * idle stops stay plain stops.
 */
export function rootVolume(diskGb: number, type: TypeInfo | undefined): { sizeGb: number; hibernate: boolean } {
	const memoryMiB = type?.MemoryInfo?.SizeInMiB ?? 0;
	const hibernate = type?.HibernationSupported === true && memoryMiB > 0 && memoryMiB < HIBERNATE_MEMORY_LIMIT_MIB;
	return { sizeGb: hibernate ? diskGb + Math.ceil(memoryMiB / 1024) : diskGb, hibernate };
}

type Ec2 = typeof import('@aws-sdk/client-ec2');

export class AwsProvisioner implements Provisioner {
	readonly kind = 'aws';
	/** What the research measured on EC2. */
	readonly expected = { createMs: 72_000, startMs: 28_000 };
	private client?: Promise<{ ec2: Ec2; client: InstanceType<Ec2['EC2Client']> }>;
	private securityGroup?: Promise<string>;
	private rootDevice?: Promise<string>;
	private types = new Map<string, Promise<TypeInfo | undefined>>();

	/** `gateway` is the origin a machine's connector dials. */
	constructor(
		private c: HostedConfig,
		private gateway: string
	) {}

	/** The SDK loads on first use, so a gateway without hosted machines never pays for it. */
	protected ec2() {
		this.client ??= (async () => {
			const ec2 = await import('@aws-sdk/client-ec2');
			const { fromIni, fromTemporaryCredentials } = await import('@aws-sdk/credential-providers');
			const credentials = fromTemporaryCredentials({
				params: { RoleArn: this.c.roleArn, RoleSessionName: 'wheelhouse-cloud', DurationSeconds: 3600 },
				...(this.c.profile ? { masterCredentials: fromIni({ profile: this.c.profile }) } : {}),
				clientConfig: { region: this.c.region }
			});
			return { ec2, client: new ec2.EC2Client({ region: this.c.region, credentials }) };
		})();
		return this.client;
	}

	/** The shared no-inbound security group, made on first use. */
	private group(): Promise<string> {
		if (this.c.network) return Promise.resolve(this.c.network.securityGroupId);
		this.securityGroup ??= (async () => {
			const { ec2, client } = await this.ec2();
			const found = await client.send(
				new ec2.DescribeSecurityGroupsCommand({
					Filters: [
						{ Name: 'group-name', Values: [SECURITY_GROUP] },
						{ Name: 'tag:wh-managed', Values: ['true'] }
					]
				})
			);
			const existing = found.SecurityGroups?.[0]?.GroupId;
			if (existing) return existing;
			const vpcs = await client.send(new ec2.DescribeVpcsCommand({ Filters: [{ Name: 'is-default', Values: ['true'] }] }));
			const vpc = vpcs.Vpcs?.[0]?.VpcId;
			if (!vpc) throw new Error('no default VPC in this region');
			const made = await client.send(
				new ec2.CreateSecurityGroupCommand({
					GroupName: SECURITY_GROUP,
					Description: 'Wheelhouse Cloud hosted machines: no inbound; connectors dial out',
					VpcId: vpc,
					TagSpecifications: [{ ResourceType: 'security-group', Tags: [MANAGED, { Key: 'Name', Value: SECURITY_GROUP }] }]
				})
			);
			return made.GroupId!;
		})().catch((err) => {
			this.securityGroup = undefined;
			throw err;
		});
		return this.securityGroup;
	}

	private root(): Promise<string> {
		this.rootDevice ??= (async () => {
			const { ec2, client } = await this.ec2();
			const r = await client.send(new ec2.DescribeImagesCommand({ ImageIds: [this.c.imageId] }));
			const name = r.Images?.[0]?.RootDeviceName;
			if (!name) throw new Error(`image ${this.c.imageId} not found`);
			return name;
		})().catch((err) => {
			this.rootDevice = undefined;
			throw err;
		});
		return this.rootDevice;
	}

	private typeInfo(type: string): Promise<TypeInfo | undefined> {
		let info = this.types.get(type);
		if (!info) {
			info = (async () => {
				const { ec2, client } = await this.ec2();
				const r = await client.send(new ec2.DescribeInstanceTypesCommand({ InstanceTypes: [type as never] }));
				return r.InstanceTypes?.[0];
			})().catch((err) => {
				this.types.delete(type);
				throw err;
			});
			this.types.set(type, info);
		}
		return info;
	}

	async create(m: InstanceSpec, idempotencyKey?: string): Promise<string> {
		if (m.region !== this.c.region) throw new Error(`this gateway runs machines in ${this.c.region} only`);
		const { ec2, client } = await this.ec2();
		const [group, root, type] = await Promise.all([this.group(), this.root(), this.typeInfo(INSTANCE_TYPES[m.size])]);
		const volume = rootVolume(SIZES[m.size].diskGb, type);
		const tags = [
			MANAGED,
			{ Key: 'Name', Value: `wh-hosted ${m.name}`.slice(0, 255) },
			{ Key: 'whc-machine', Value: m.machineId },
			{ Key: 'whc-user', Value: m.userId }
		];
		const r = await client.send(
			new ec2.RunInstancesCommand({
				ImageId: this.c.imageId,
				InstanceType: INSTANCE_TYPES[m.size] as never,
				MinCount: 1,
				MaxCount: 1,
				...(idempotencyKey ? { ClientToken: idempotencyKey } : {}),
				SecurityGroupIds: [group],
				...(this.c.network ? { SubnetId: this.c.network.subnetId } : {}),
				...(this.c.sshKeyName ? { KeyName: this.c.sshKeyName } : {}),
				UserData: Buffer.from(provisionUserData({ gateway: this.gateway, token: m.token, name: m.name, machineId: m.machineId, provider: 'aws', answers: m.answers, pins: m.pins, crew: m.crew })).toString('base64'),
				MetadataOptions: { HttpTokens: 'required', HttpEndpoint: 'enabled', HttpPutResponseHopLimit: 1 },
				...(volume.hibernate ? { HibernationOptions: { Configured: true } } : {}),
				BlockDeviceMappings: [{ DeviceName: root, Ebs: { VolumeSize: volume.sizeGb, VolumeType: 'gp3', Encrypted: true, DeleteOnTermination: true } }],
				TagSpecifications: [
					{ ResourceType: 'instance', Tags: tags },
					{ ResourceType: 'volume', Tags: tags }
				]
			})
		);
		const id = r.Instances?.[0]?.InstanceId;
		if (!id) throw new Error('RunInstances returned no instance');
		return id;
	}

	async start(instanceId: string) {
		const { ec2, client } = await this.ec2();
		await client.send(new ec2.StartInstancesCommand({ InstanceIds: [instanceId] }));
	}

	async stop(instanceId: string) {
		const { ec2, client } = await this.ec2();
		await client.send(new ec2.StopInstancesCommand({ InstanceIds: [instanceId] }));
	}

	/** Only an instance launched with hibernation configured can hibernate: older machines can't. */
	async canHibernate(instanceId: string): Promise<boolean> {
		return (await this.describe(instanceId))?.HibernationOptions?.Configured === true;
	}

	async hibernate(instanceId: string) {
		const { ec2, client } = await this.ec2();
		await client.send(new ec2.StopInstancesCommand({ InstanceIds: [instanceId], Hibernate: true }));
	}

	async destroy(instanceId: string) {
		const { ec2, client } = await this.ec2();
		try {
			await client.send(new ec2.TerminateInstancesCommand({ InstanceIds: [instanceId] }));
		} catch (err) {
			// Already gone (deleted outside the gateway, or long terminated): nothing left to delete.
			if ((err as Error).name !== 'InvalidInstanceID.NotFound') throw err;
		}
	}

	verifyIdentity(proof: AwsInstanceIdentityProof, instanceId: string) {
		const accountId = /^arn:aws:iam::(\d{12}):role\//.exec(this.c.roleArn)?.[1];
		if (!accountId) return undefined;
		return verifyAwsInstanceIdentity(proof, { accountId, instanceId, region: this.c.region, imageId: this.c.imageId }, this.c.identityKey);
	}

	async state(instanceId: string): Promise<InstanceState | undefined> {
		return (await this.describe(instanceId))?.State?.Name as InstanceState | undefined;
	}

	private async describe(instanceId: string) {
		const { ec2, client } = await this.ec2();
		// Filtering by id (not InstanceIds) so an id AWS no longer knows comes back empty, not as an error.
		const r = await client.send(new ec2.DescribeInstancesCommand({ Filters: [{ Name: 'instance-id', Values: [instanceId] }] }));
		return r.Reservations?.[0]?.Instances?.[0];
	}
}

/** Where the machine's Wheelhouse reads its setup answers: its config directory (~/.config/wheelhouse). */
const WHEELHOUSE_CONFIG = '/home/captain/.config/wheelhouse';

/**
 * The first-boot script for a machine from the golden image: it hands the connector the gateway,
 * the one-time provisioning token, the machine's id and its owner's passkeys to pin, then starts the
 * connector, which pairs itself and keeps the tunnel up. The token works once and expires; nothing
 * else secret is in user data (passkeys travel as their public keys).
 *
 * With setup answers it also writes them for Wheelhouse (setup-answers.json, agents.ts) and
 * restarts it, since it started at boot before this ran: its setup wizard then starts with the
 * agent and who pays, and the Firstmate session runs in that agent. An older image fixed the
 * agent to Claude Code (WHEELHOUSE_HARNESS in a drop-in), which would win over the answers, so
 * that drop-in goes.
 *
 * A room (a machine of a second mate's own) also gets ready for its parent Firstmate to seed it over
 * SSH, once the connector is up: Firstmate's fixed remote entrypoint on sshd's non-interactive PATH,
 * and Herdr, the session backend a remote mate needs, from Firstmate's own pinned, checksum-verified
 * installer. Images from before carry neither; a failure there leaves the machine usable and the
 * parent's own readiness check names what is missing.
 */
export function provisionUserData(p: { gateway: string; token: string; name: string; machineId: string; provider?: 'aws'; answers?: SetupAnswers | null; pins?: PinnedPasskey[]; crew?: Crew }): string {
	const json = JSON.stringify({ gateway: p.gateway, token: p.token, name: p.name, machineId: p.machineId, provider: p.provider, pins: p.pins ?? [] });
	const answers = p.answers
		? [
				`install -d -m 0700 -o captain -g captain /home/captain/.config ${WHEELHOUSE_CONFIG}`,
				`cat > ${WHEELHOUSE_CONFIG}/setup-answers.json <<'JSON'`,
				answersJson(p.answers, `${new URL(p.gateway).origin}/`),
				'JSON',
				`chown captain:captain ${WHEELHOUSE_CONFIG}/setup-answers.json`,
				'rm -f /etc/systemd/system/wheelhouse.service.d/harness.conf',
				'systemctl daemon-reload',
				'systemctl restart wheelhouse.service'
			]
		: [];
	return [
		'#!/bin/bash',
		`# Wheelhouse Cloud hosted machine ${p.machineId}: pair the connector with its provisioning token.`,
		'set -eu',
		'install -d -m 0700 -o captain -g captain /var/lib/whc-hosted',
		'umask 077',
		"cat > /var/lib/whc-hosted/provision.json <<'JSON'",
		json,
		'JSON',
		'chown captain:captain /var/lib/whc-hosted/provision.json',
		...answers,
		// Existing images run the previous updater before starting Wheelhouse. Repair
		// its private staging-directory mode before captain starts the new connector.
		'chmod 0755 /opt/whc-connector',
		'systemctl enable --now whc-connector.service',
		...(p.crew === 'room' ? REMOTE_MATE_READY : []),
		''
	].join('\n');
}

/**
 * A room's first-boot steps for a remote second mate (provisionUserData). Firstmate's remote doctor,
 * asked to fix a host over SSH, starts its job worker and Herdr server as children of that SSH session,
 * which then never closes; so the room runs the doctor's own repair itself at every boot (it stops when
 * idle and wakes), as captain, and leaves what it started running.
 */
const REMOTE_MATE_READY = [
	'ln -sfn /home/captain/firstmate/bin/fm-remote-entrypoint.sh /usr/local/bin/fm-remote-entrypoint.sh || true',
	"runuser -u captain -- env HOME=/home/captain bash -c 'install -d -m 0755 ~/.local/bin && ln -sfn ~/firstmate/bin/fm-remote-entrypoint.sh ~/.local/bin/fm-remote-entrypoint.sh && bash ~/firstmate/bin/fm-install-herdr.sh ~/.local/bin' || echo 'whc: herdr install failed' >&2",
	"cat > /etc/systemd/system/fm-remote-ready.service <<'UNIT'",
	'[Unit]',
	'Description=Firstmate remote second-mate readiness (job worker and Herdr server)',
	'Wants=network-online.target',
	'After=network-online.target',
	'[Service]',
	'Type=oneshot',
	'User=captain',
	'Environment=HOME=/home/captain PATH=/home/captain/.local/bin:/home/captain/.npm-global/bin:/usr/local/bin:/usr/bin:/bin',
	'ExecStart=-/bin/bash /home/captain/firstmate/bin/fm-remote-doctor.sh --fix --automatic',
	'StandardInput=null',
	'RemainAfterExit=yes',
	'KillMode=process',
	'TimeoutStartSec=300',
	'[Install]',
	'WantedBy=multi-user.target',
	'UNIT',
	'systemctl daemon-reload',
	"systemctl enable --now fm-remote-ready.service || echo 'whc: remote readiness did not start' >&2"
];
