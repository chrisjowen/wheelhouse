import { invalidateAll } from '$app/navigation';
import { page } from '$app/state';
import { SESSION_HEADER } from '$lib/client/messages';
import { FLEET_COOKIE, NO_FLEET, type FleetsResult, type FleetsView } from '$lib/fleets';

/**
 * A change to the captain's fleets, made here in their own browser (POST
 * /api/fleet/fleets, through this Mac's pairing): make a fleet, look up or use an
 * invite, take a machine of theirs out of a fleet or put it back.
 */
export async function fleetsChange<T>(
	sessionToken: string,
	path: string,
	body: unknown = {}
): Promise<FleetsResult<T>> {
	try {
		const r = await fetch('/api/fleet/fleets', {
			method: 'POST',
			headers: { 'content-type': 'application/json', [SESSION_HEADER]: sessionToken },
			body: JSON.stringify({ path, body })
		});
		const got = (await r.json().catch(() => null)) as
			(T & { message?: string; code?: string | null; manage?: string | null }) | null;
		if (r.ok && got) return { ok: true, value: got };
		return {
			ok: false,
			status: r.status,
			code: got?.code ?? null,
			message: got?.message ?? `Wheelhouse could not do that (${r.status}).`,
			manage: got?.manage ?? null
		};
	} catch {
		return {
			ok: false,
			status: 0,
			code: null,
			message: 'Wheelhouse could not be reached. Try again.',
			manage: null
		};
	}
}

/** The fleet the captain selected (the fleet cookie's slug, or `NO_FLEET`), if they chose. */
export function chosenFleet(): string | null {
	if (typeof document === 'undefined') return null;
	const got = document.cookie
		.split(';')
		.map((c) => c.trim())
		.find((c) => c.startsWith(`${FLEET_COOKIE}=`));
	if (!got) return null;
	try {
		return decodeURIComponent(got.slice(FLEET_COOKIE.length + 1)) || null;
	} catch {
		return null;
	}
}

/**
 * The selected fleet's slug, as the header's fleet switcher shows it (else the fleet cookie's),
 * or null for none: what a page, a mention or an ask uses, never asking which.
 */
export function selectedFleet(): string | null {
	const slug =
		(page.data.fleetChip as FleetsView | null | undefined)?.current?.slug ?? chosenFleet();
	return slug === NO_FLEET ? null : slug;
}

/**
 * Select this fleet, or none (`null`), from now on: every Fleet page, the chat's `@`
 * mentions, alerts and ship events use it, without asking again.
 */
export async function lookAtFleet(slug: string | null): Promise<void> {
	document.cookie = `${FLEET_COOKIE}=${encodeURIComponent(slug ?? NO_FLEET)}; path=/; max-age=31536000; samesite=lax`;
	await invalidateAll();
}
