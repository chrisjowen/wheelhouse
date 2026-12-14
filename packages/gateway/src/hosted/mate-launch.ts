// A second mate on a new machine of its own (docs/gateway-contracts.md, "New mate machine"). A mate
// never goes on a machine that already exists: asking for one, from Fleetyard's page or a paired
// computer's machines API, records a pending launch, and only its owner's passkey launches it. That one
// approval creates a room (a machine for second mates only) with an id reserved beforehand, signs its
// first mate list for the asking computer's SSH key when there is one, and records the mate on it. The
// parent Firstmate then seeds and starts the mate's home over SSH, its own remote second-mate path:
// Fleetyard never runs anything on the machine.
import { machineSlug } from '../protocol.js';
import { fits } from '../entitlements/resolve.js';
import type { Entitlements } from '../entitlements/service.js';
import { type HostedMachine, type Mate, type MateLaunch, type Store, type User } from '../store.js';
import { DEFAULT_ANSWERS, parseAnswers, type SetupAnswers } from './agents.js';
import { DEFAULT_REGION, isPlan, isSize, type Plan, type Size } from './catalog.js';
import { Hosted, HOSTED_SOON, HostedError } from './hosted.js';

/** A mate's name: it names its home folder and its machine too. */
export const MATE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PROJECT = /^[A-Za-z0-9][\w.-]*(\/[A-Za-z0-9][\w.-]*)?$/;
const MAX_PROJECTS = 20;
/** A launch's request id: a UUID its asker makes, so a retry names the same launch. */
export const LAUNCH_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What a new mate and its machine are to be. */
export interface MateAsk {
	name: string;
	charter: string;
	/** Comma-separated, as mates keep them. */
	projects: string;
	size: Size;
	region: string;
	plan: Plan;
	answers: SetupAnswers;
}

/** Checks a request for a new mate on a machine of its own; returns what is wrong with it, if anything. */
export function checkMateAsk(input: Record<string, unknown>, region = DEFAULT_REGION): MateAsk | string {
	const name = String(input.name ?? '').trim().toLowerCase();
	if (!MATE_NAME.test(name)) return 'Name it with lower-case letters, digits and dashes, up to 40.';
	const charter = String(input.charter ?? '').trim();
	if (!charter) return 'Give it a charter: what it owns and what it leaves alone.';
	if (charter.length > 1000) return 'Keep the charter to 1000 characters.';
	const list = Array.isArray(input.projects) ? input.projects.map(String) : String(input.projects ?? '').split(',');
	const projects = list.map((p) => p.trim()).filter(Boolean);
	if (projects.length > MAX_PROJECTS) return `Name up to ${MAX_PROJECTS} projects.`;
	const bad = projects.find((p) => p.length > 100 || !PROJECT.test(p));
	if (bad !== undefined) return `${bad.slice(0, 100)} is not a project name: use a repository name, or owner/name.`;
	if (!isSize(input.size)) return 'Pick a size.';
	if (input.region !== region) return 'Pick a region that is open.';
	const plan = input.plan === undefined || input.plan === '' ? 'auto' : input.plan;
	if (!isPlan(plan)) return 'Pick how it keeps running.';
	let answers = DEFAULT_ANSWERS;
	if (input.agent !== undefined && input.agent !== '') {
		const a = parseAnswers(input.agent, input.pay);
		if (typeof a === 'string') return a;
		answers = a;
	}
	return { name, charter, projects: [...new Set(projects)].join(', '), size: input.size, region: input.region, plan, answers };
}

/** Where a mate launch is, for whoever watches it come up. */
export type MateLaunchPhase =
	| 'approve' // waiting for its owner's passkey on Fleetyard
	| 'expired' // not approved in time: nothing was created
	| 'failed' // approved, but its machine could not be created
	| 'provisioning' // its machine is being created
	| 'connecting' // its machine runs, its connector is not online yet
	| 'link' // up, but the asking computer is not on its mate list yet
	| 'seed' // up and reachable over SSH: its parent seeds and starts the mate's home
	| 'running' // its connector reports the mate's home
	| 'stopped' // its machine is stopped: start it to go on
	| 'gone'; // its machine was deleted

/** A launch's phase, from its record and, once launched, its machine as the asker sees it. */
export function mateLaunchPhase(
	l: MateLaunch,
	machine: { state: string; reachable: boolean; keysReady: boolean } | undefined,
	homeReported: boolean,
	now = Date.now()
): MateLaunchPhase {
	if (l.state === 'pending') return l.expires_at > now ? 'approve' : 'expired';
	if (l.state === 'failed') return 'failed';
	if (l.state === 'launching') return 'provisioning';
	if (!machine) return 'gone';
	if (machine.state === 'deleting' || machine.state === 'deleted') return 'gone';
	if (machine.state === 'failed') return 'failed';
	if (machine.state === 'provisioning') return 'provisioning';
	if (machine.state === 'stopped' || machine.state === 'stopping') return 'stopped';
	if (!machine.reachable) return 'connecting';
	if (homeReported) return 'running';
	return machine.keysReady || !l.ssh_key_id ? 'seed' : 'link';
}

export class MateLaunches {
	constructor(
		private store: Store,
		private hosted: Hosted,
		private entitlements: Entitlements
	) {}

	/**
	 * Records a launch waiting for its owner's passkey, or returns the one `requestId` already names.
	 * Throws a HostedError, worded for its owner, when it could not be launched.
	 */
	async ask(
		user: User,
		a: MateAsk & { parentRef: string; deviceId: string | null; sshKeyId: string | null; ephemeral?: boolean; launchedFor?: string | null },
		requestId: string
	): Promise<MateLaunch> {
		if (!LAUNCH_REQUEST_ID.test(requestId)) throw new HostedError('The launch request id must be a UUID.');
		const prior = await this.store.getMateLaunchByRequest(user.id, requestId);
		if (prior) {
			const same =
				prior.device_id === a.deviceId && prior.parent_ref === a.parentRef && prior.name === a.name && prior.charter === a.charter && prior.projects === a.projects &&
				prior.size === a.size && prior.region === a.region && prior.plan === a.plan && prior.agent === a.answers.agent && prior.auth === a.answers.auth &&
				prior.provider === a.answers.provider && prior.ssh_key_id === a.sshKeyId && prior.ephemeral === (a.ephemeral ?? false) && prior.launched_for === (a.launchedFor ?? null);
			if (!same) throw new HostedError('This launch id was already used for a different request.');
			return prior;
		}
		if (!this.hosted.enabled) throw new HostedError('Hosted machines are not available on this gateway.');
		if (!(await this.hosted.canCreate(user, 'room'))) throw new HostedError(HOSTED_SOON);
		await this.fits(user, a.name);
		return this.store.createMateLaunch({
			user_id: user.id,
			request_id: requestId,
			device_id: a.deviceId,
			parent_ref: a.parentRef,
			name: a.name,
			charter: a.charter,
			projects: a.projects,
			size: a.size,
			region: a.region,
			plan: a.plan,
			agent: a.answers.agent,
			auth: a.answers.auth,
			provider: a.answers.provider,
			ssh_key_id: a.sshKeyId,
			ephemeral: a.ephemeral ?? false,
			launched_for: a.launchedFor ?? null
		});
	}

	/** Whether a new mate called `name`, on a new machine called the same, still fits the account. */
	private async fits(user: User, name: string): Promise<void> {
		const [mates, machines] = await Promise.all([this.store.listMates(user.id), this.store.listHosted(user.id)]);
		if (mates.some((m) => m.name === name)) throw new HostedError(`You already have a mate called ${name}.`);
		const { limits } = (await this.entitlements.personal(user.id)).cloud_second_mates;
		if (!fits(limits.mates, mates.length)) throw new HostedError(`You can have up to ${limits.mates} second mates.`);
		const live = machines.filter((m) => m.state !== 'deleted');
		if (!fits(limits.hosted_machines, live.length)) throw new HostedError(`You can have up to ${limits.hosted_machines} hosted machines. Delete one first.`);
		const twin = live.find((m) => m.name.toLowerCase() === name || machineSlug(m.name) === machineSlug(name));
		if (twin) throw new HostedError(`Its machine would be called ${name}, and ${twin.name} already has that name. Pick another.`);
		if (!(await this.hosted.ownerPins(user.id)).length) throw new HostedError('Your account has no passkey a machine can check. Add one on Account first.');
	}

	/**
	 * Its owner's passkey approved it: launches its machine with the reserved id, keeps the mate list
	 * that passkey signed for it (if any), and records the mate. Once only: a launch already approved
	 * comes back as it is.
	 */
	async approve(user: User, l: MateLaunch, signed?: { content: string; assertion: string }): Promise<{ launch: MateLaunch; machine?: HostedMachine; mate?: Mate }> {
		const claimed = await this.store.claimMateLaunch(l.id, user.id);
		if (!claimed) {
			const now = (await this.store.getMateLaunch(l.id, user.id)) ?? l;
			if (now.state === 'pending') throw new HostedError('This launch waited too long for your passkey. Ask for it again.');
			return { launch: now };
		}
		try {
			await this.fits(user, claimed.name);
			let machine = await this.hosted.create(
				user,
				{ name: claimed.name, size: claimed.size as Size, region: claimed.region, plan: claimed.plan as Plan, crew: 'room', answers: { agent: claimed.agent, auth: claimed.auth, provider: claimed.provider } as SetupAnswers },
				claimed.machine_id,
				{ id: claimed.machine_id }
			);
			if (claimed.ephemeral || claimed.launched_for) machine = (await this.store.updateHosted(machine.id, { ephemeral: claimed.ephemeral, launched_for: claimed.launched_for })) ?? machine;
			// Its first list: nothing else can have signed one for a machine that did not exist.
			if (signed && (await this.store.putMateList(machine.id, user.id, 1, signed.content, signed.assertion))) await this.hosted.deliverSsh(machine);
			const mate = await this.store.createMate({
				user_id: user.id,
				name: claimed.name,
				charter: claimed.charter,
				parent_ref: claimed.parent_ref,
				machine_ref: `hosted:${machine.id}`,
				projects: claimed.projects,
				home: claimed.name
			});
			const launch = (await this.store.finishMateLaunch(claimed.id, user.id, { state: 'launched', mate_id: mate.id }))!;
			return { launch, machine, mate };
		} catch (err) {
			const message = err instanceof HostedError ? err.message : 'Its machine could not be created. Try again in a little while.';
			const launch = (await this.store.finishMateLaunch(claimed.id, user.id, { state: 'failed', message }))!;
			if (!(err instanceof HostedError)) console.error(`mates: launching ${claimed.id} failed:`, (err as Error).message);
			return { launch };
		}
	}
}
