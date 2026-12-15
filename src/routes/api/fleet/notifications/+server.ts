import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { notifyOn, notifyRefuse } from '$lib/server/cloud/notify-route';
import { FLEET_COOKIE } from '$lib/fleets';
import { currentFleets } from '$lib/server/runtime';
import {
	defaultActions,
	handFleet,
	isNotifyKind,
	line,
	SENDABLE_KINDS,
	type NotifyAbout,
	type OutgoingNotification
} from '$lib/notifications';
import { toOf } from '$lib/server/cloud/notify-rules';
import type { RequestHandler } from './$types';

const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * The captain's fleet notifications (docs/notifications.md; cloud/notifications.ts):
 *
 * - `GET`: every fleet's, as the chat's Fleet thread and the rail read them, after asking
 *   Fleetyard what changed.
 * - `POST { fleet?, clientId, kind, to, title, body?, about?, via: 'manual' | 'slash', re? }`:
 *   one sent by hand, from an `@` mention or `/notify` in the chat, as the
 *   captain, from their own browser session (Origin and session token are checked in
 *   hooks.server.ts). Without `fleet`, to the captain's one team fleet, or the current one
 *   while it is a team fleet; with several and neither, refused with their names.
 *
 * Not there while Fleet is off.
 */
export const GET: RequestHandler = async () => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	await on.local.notify.sync().catch(() => {});
	return json(await on.local.notify.view(), { headers: NO_STORE });
};

export const POST: RequestHandler = async ({ request, cookies }) => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	const read = await readJson(request, 16 * 1024);
	if (!read.ok) return read.response;
	const b = read.body;
	const via = b.via === 'slash' ? 'slash' : 'manual';
	if (!isNotifyKind(b.kind) || !SENDABLE_KINDS.includes(b.kind))
		return notifyRefuse(`Choose a kind: ${SENDABLE_KINDS.join(', ')}.`, 400);
	const to = toOf(b.to);
	if (!to) return notifyRefuse('Say who it is for: the fleet, people by login, or a team.', 400);
	const title = line(b.title, 120);
	if (!title) return notifyRefuse('Write something to send.', 400);
	const body = typeof b.body === 'string' ? b.body.trim().slice(0, 1000) : '';
	if (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId))
		return notifyRefuse('clientId is 8 to 64 letters, digits, dashes or underscores.', 400);
	const about: NotifyAbout = {};
	const a = (b.about ?? {}) as Record<string, unknown>;
	const task = (a.task ?? null) as Record<string, unknown> | null;
	if (task && typeof task.id === 'string')
		about.task = {
			id: task.id.slice(0, 128),
			title: line(task.title, 200) ?? task.id.slice(0, 128),
			...(typeof task.project === 'string' ? { project: task.project.slice(0, 100) } : {})
		};
	const pr = (a.pr ?? null) as Record<string, unknown> | null;
	if (pr && typeof pr.url === 'string' && /^https:\/\/github\.com\//.test(pr.url))
		about.pr = {
			url: pr.url,
			repo: line(pr.repo, 200) ?? '',
			number: typeof pr.number === 'number' ? pr.number : 0,
			...(line(pr.title, 300) ? { title: line(pr.title, 300)! } : {})
		};
	const view = await on.local.notify.view();
	const picked = typeof b.fleet === 'string' ? b.fleet : null;
	// The fleet Fleet's pages look at, asked only when it decides between several.
	const current =
		!picked && view.fleets.length > 1
			? ((await currentFleets(cookies.get(FLEET_COOKIE) ?? null)).current?.slug ?? null)
			: null;
	const chosen = handFleet(view.fleets, picked, current);
	if (!chosen.ok) return notifyRefuse(chosen.why, 400);
	const fleet = chosen.slug;
	const out: OutgoingNotification = {
		clientId: b.clientId,
		kind: b.kind,
		to,
		title,
		...(body ? { body } : {}),
		about,
		actions: defaultActions(b.kind, about.pr?.url ?? null),
		source: { via },
		...(typeof b.re === 'string' ? { re: b.re.slice(0, 80) } : {})
	};
	const got = await on.local.rules.deliver(
		fleet,
		out,
		view.fleets.find((f) => f.slug === fleet)?.name
	);
	return got.ok
		? json({ ...got.value, fleet }, { headers: NO_STORE })
		: notifyRefuse(got.message, got.status || 502);
};
