import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { notifyOn, notifyRefuse } from '$lib/server/cloud/notify-route';
import { SAMPLE_KINDS } from '$lib/server/cloud/notifications';
import type { RequestHandler } from './$types';

/**
 * The preview's Send a sample (WHEELHOUSE_PREVIEW_NOTIFICATIONS only): `GET` lists the
 * samples, `POST { kind }` makes one arrive, as a member's ship or a fleet's GitHub source
 * would send it. Fleetyard's own Send a sample event does this for a real source.
 */
export const GET: RequestHandler = async () => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	if (!on.local.hub) return notifyRefuse('Samples are only in a preview.', 404);
	return json({ samples: SAMPLE_KINDS }, { headers: NO_STORE });
};

export const POST: RequestHandler = async ({ request }) => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	if (!on.local.hub) return notifyRefuse('Samples are only in a preview.', 404);
	const read = await readJson(request, 1024);
	if (!read.ok) return read.response;
	const kind = SAMPLE_KINDS.find((s) => s.kind === read.body.kind)?.kind;
	if (!kind) return notifyRefuse('Choose one of the samples.', 400);
	const title = await on.local.hub.sample(kind);
	await on.local.notify.sync();
	return json({ title }, { headers: NO_STORE });
};
