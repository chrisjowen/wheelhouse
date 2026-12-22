import { shipFleets } from '../../fleets';
import type { TaskSummary } from '../../types';
import { githubPull } from '../firstmate/evidence';
import { currentFleets, fleetMembersCloud, getRuntime } from '../runtime';
import { commsRefuse } from './comms-route';
import type { CloudFleets } from './fleets';
import { ghPr } from './fleet-reviews';
import type { SendNote } from './review-requests';

/**
 * What the `/api/fleet/review-requests*` routes share (lib/reviewrequests.ts): Fleet on, the
 * fleets this Mac is in where Fleetyard has the review loop on for the captain, a note to
 * this computer's Firstmate, and the facts of one of the captain's own PRs. Wheelhouse's own
 * switch (Settings → Experimental) is checked before any of them runs (hooks.server.ts).
 */
export async function loopFleets(): Promise<
	| { ok: true; cloud: CloudFleets; fleets: { slug: string; name: string }[] }
	| { ok: false; response: Response }
> {
	// As a live preview's requests for feedback: there in Fleet's first version too.
	const cloud = await fleetMembersCloud();
	if (!cloud)
		return {
			ok: false,
			response: commsRefuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404)
		};
	const view = await currentFleets();
	return {
		ok: true,
		cloud,
		fleets: shipFleets(view.list)
			.filter((f) => f.reviewLoop === true)
			.map((f) => ({ slug: f.slug, name: f.name }))
	};
}

/** One note to this computer's Firstmate, idempotent by request id; null while messages are off. */
export async function firstmateNote(): Promise<SendNote | null> {
	const runtime = await getRuntime();
	const messenger = runtime.configured ? runtime.messenger : null;
	if (!messenger) return null;
	return async (requestId, text) => {
		const r = await messenger.send({ requestId, text, taskId: null });
		if (!r.ok) return { ok: false, error: r.error };
		return r.message.delivery === 'failed'
			? { ok: false, error: r.message.deliveryDetail ?? undefined }
			: { ok: true };
	};
}

/** Two addresses of the same GitHub PR. */
export function samePr(a: string, b: string): boolean {
	const x = githubPull(a);
	const y = githubPull(b);
	return (
		!!x &&
		!!y &&
		x.number === y.number &&
		`${x.owner}/${x.repo}`.toLowerCase() === `${y.owner}/${y.repo}`.toLowerCase()
	);
}

/**
 * A task's PR as Fleetyard takes it: from the task as Wheelhouse knows it, never an address
 * a page sent, with its title and size from GitHub where `gh` can read them.
 */
export async function prOf(
	task: Pick<TaskSummary, 'pr' | 'title'>
): Promise<{ ok: true; pr: Record<string, unknown> } | { ok: false; message: string }> {
	const url = task.pr?.url ?? '';
	const pull = githubPull(url);
	if (!pull)
		return { ok: false, message: 'Only a task’s GitHub pull request can go to the fleet.' };
	const facts = await ghPr(url);
	if (facts && facts.state !== 'open')
		return { ok: false, message: 'This PR is merged or closed: there is nothing to review.' };
	return {
		ok: true,
		pr: {
			repo: `${pull.owner}/${pull.repo}`,
			number: pull.number,
			url: `https://github.com/${pull.owner}/${pull.repo}/pull/${pull.number}`,
			title: (facts?.title ?? task.title).slice(0, 200),
			...(facts?.add !== undefined ? { add: facts.add } : {}),
			...(facts?.del !== undefined ? { del: facts.del } : {}),
			...(facts?.files !== undefined ? { files: facts.files } : {})
		}
	};
}
