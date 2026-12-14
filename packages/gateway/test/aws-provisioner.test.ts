// The EC2 provisioner's requests, as the SDK would send them: launched able to hibernate (encrypted
// root with room for its memory) where the type allows, and hibernated or not on request.
import * as ec2 from '@aws-sdk/client-ec2';
import { describe, expect, it } from 'vitest';
import { AwsProvisioner, rootVolume, type TypeInfo } from '../src/hosted/aws.js';
import type { InstanceSpec } from '../src/hosted/provisioner.js';
import type { HostedConfig } from '../src/config.js';

type Command = { constructor: { name: string }; input: Record<string, any> };

/** The real provisioner over a client that records each command and answers it like EC2. */
class Recorded extends AwsProvisioner {
	sent: Command[] = [];

	constructor(
		private type: TypeInfo | undefined,
		private instance: Record<string, unknown> = {},
		network?: HostedConfig['network']
	) {
		super({ roleArn: 'arn:aws:iam::123456789012:role/wheelhouse-provisioner', region: 'us-east-1', imageId: 'ami-0123456789abcdef0', network }, 'https://cloud.test');
	}

	protected override ec2() {
		const answer = (c: Command): unknown => {
			switch (c.constructor.name) {
				case 'DescribeSecurityGroupsCommand':
					return { SecurityGroups: [{ GroupId: 'sg-shared' }] };
				case 'DescribeImagesCommand':
					return { Images: [{ RootDeviceName: '/dev/sda1' }] };
				case 'DescribeInstanceTypesCommand':
					return { InstanceTypes: this.type ? [this.type] : [] };
				case 'RunInstancesCommand':
					return { Instances: [{ InstanceId: 'i-new' }] };
				case 'DescribeInstancesCommand':
					return { Reservations: [{ Instances: [this.instance] }] };
				default:
					return {};
			}
		};
		const client = {
			send: async (c: Command) => {
				this.sent.push(c);
				return answer(c);
			}
		};
		return Promise.resolve({ ec2, client: client as unknown as ec2.EC2Client });
	}

	sentOf(name: string) {
		return this.sent.filter((c) => c.constructor.name === name).map((c) => c.input);
	}
}

const spec: InstanceSpec = { machineId: 'm-1', userId: 'u-1', name: 'deck', size: 'small', region: 'us-east-1', token: 'token', answers: null, pins: [] };
const T3_MEDIUM: TypeInfo = { HibernationSupported: true, MemoryInfo: { SizeInMiB: 4096 } };

describe('the EC2 provisioner and hibernation', () => {
	it('launches into the operator network without creating a security group', async () => {
		const p = new Recorded(T3_MEDIUM, {}, { subnetId: 'subnet-example', securityGroupId: 'sg-example' });
		expect(await p.create(spec)).toBe('i-new');
		expect(p.sentOf('RunInstancesCommand')[0]).toMatchObject({ SubnetId: 'subnet-example', SecurityGroupIds: ['sg-example'] });
		expect(p.sentOf('DescribeSecurityGroupsCommand')).toEqual([]);
		expect(p.sentOf('CreateSecurityGroupCommand')).toEqual([]);
	});

	it('launches a type that can hibernate with hibernation on and an encrypted root with room for its memory', async () => {
		const p = new Recorded(T3_MEDIUM);
		expect(await p.create(spec)).toBe('i-new');
		expect(p.sentOf('DescribeInstanceTypesCommand')).toEqual([{ InstanceTypes: ['t3.medium'] }]);
		const [run] = p.sentOf('RunInstancesCommand');
		expect(run!.HibernationOptions).toEqual({ Configured: true });
		// The small size's 40 GB disk, plus 4 GiB for its memory.
		expect(run!.BlockDeviceMappings).toEqual([{ DeviceName: '/dev/sda1', Ebs: { VolumeSize: 44, VolumeType: 'gp3', Encrypted: true, DeleteOnTermination: true } }]);
	});

	it('launches a type that cannot hibernate without it, with the catalogue disk, still encrypted', async () => {
		const p = new Recorded({ HibernationSupported: false, MemoryInfo: { SizeInMiB: 4096 } });
		await p.create(spec);
		const [run] = p.sentOf('RunInstancesCommand');
		expect(run).not.toHaveProperty('HibernationOptions');
		expect(run!.BlockDeviceMappings[0].Ebs).toEqual({ VolumeSize: 40, VolumeType: 'gp3', Encrypted: true, DeleteOnTermination: true });
	});

	it('asks EC2 about each instance type once', async () => {
		const p = new Recorded(T3_MEDIUM);
		await p.create(spec);
		await p.create(spec);
		expect(p.sentOf('DescribeInstanceTypesCommand')).toHaveLength(1);
	});

	it('sizes the root for memory only where hibernation is possible', () => {
		expect(rootVolume(60, { HibernationSupported: true, MemoryInfo: { SizeInMiB: 16384 } })).toEqual({ sizeGb: 76, hibernate: true });
		expect(rootVolume(80, { HibernationSupported: true, MemoryInfo: { SizeInMiB: 32768 } })).toEqual({ sizeGb: 112, hibernate: true });
		// Linux can't hibernate with 150 GiB of memory or more.
		expect(rootVolume(80, { HibernationSupported: true, MemoryInfo: { SizeInMiB: 150 * 1024 } })).toEqual({ sizeGb: 80, hibernate: false });
		expect(rootVolume(40, { HibernationSupported: true })).toEqual({ sizeGb: 40, hibernate: false });
		expect(rootVolume(40, undefined)).toEqual({ sizeGb: 40, hibernate: false });
	});

	it('hibernates only an instance launched able to, and says which is which', async () => {
		expect(await new Recorded(T3_MEDIUM, { HibernationOptions: { Configured: true } }).canHibernate('i-1')).toBe(true);
		expect(await new Recorded(T3_MEDIUM, { HibernationOptions: { Configured: false } }).canHibernate('i-1')).toBe(false);
		// A machine launched before hibernation: EC2 reports no option at all.
		expect(await new Recorded(T3_MEDIUM, {}).canHibernate('i-1')).toBe(false);
		const p = new Recorded(T3_MEDIUM);
		await p.hibernate('i-1');
		await p.stop('i-1');
		expect(p.sentOf('StopInstancesCommand')).toEqual([{ InstanceIds: ['i-1'], Hibernate: true }, { InstanceIds: ['i-1'] }]);
	});
});
