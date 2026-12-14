import { json } from '@sveltejs/kit';
import { NO_STORE } from '../http';
import { fleetNotifyOn, localNotify } from '../runtime';

/** What the `/api/fleet/notifications*` and `/api/fleet/alerts` routes share. */

export const notifyRefuse = (message: string, status: number) =>
	json({ message }, { status, headers: NO_STORE });

/** The captain's notifications and alerts, or why they aren't there (Fleet off). */
export async function notifyOn(): Promise<
	{ ok: true; local: ReturnType<typeof localNotify> } | { ok: false; response: Response }
> {
	if (!(await fleetNotifyOn()))
		return {
			ok: false,
			response: notifyRefuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404)
		};
	return { ok: true, local: localNotify() };
}

/** A route's answer from a service result. */
export const answer = <T>(
	got: { ok: true; value: T } | { ok: false; status: number; message: string }
) =>
	got.ok
		? json(got.value ?? { ok: true }, { headers: NO_STORE })
		: notifyRefuse(got.message, got.status || 502);
