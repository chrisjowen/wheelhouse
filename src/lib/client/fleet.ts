import { SESSION_HEADER } from '$lib/client/messages';
import type { FleetView, JoinedFleet } from '$lib/fleet';
import type { KnowledgeSetupView } from '$lib/knowledge';

/**
 * The fleet this ship is in, asked again of this Wheelhouse (GET /api/fleet/membership),
 * for Fleet → Remotes and Fleet → Overview; null when it could not be asked.
 */
export async function readFleet(): Promise<FleetView | null> {
	try {
		const r = await fetch('/api/fleet/membership');
		return r.ok ? ((await r.json()) as FleetView) : null;
	} catch {
		return null;
	}
}

/** What a membership action answered: the view after it, and its words. */
export interface FleetActed {
	ok: boolean;
	view: FleetView | null;
	/** Why it failed, when it did. */
	error: string;
	/** A word on what it did, when it did. */
	note: string;
	/** The fleets a pairing key joined as it connected this Mac (redeem); empty otherwise. */
	joined: JoinedFleet[];
}

/** Join, cancel, check, leave, or change the saved gateways (POST /api/fleet/membership). */
export async function fleetAction(
	sessionToken: string,
	action: string,
	extra: Record<string, unknown> = {}
): Promise<FleetActed> {
	try {
		const r = await fetch('/api/fleet/membership', {
			method: 'POST',
			headers: { 'content-type': 'application/json', [SESSION_HEADER]: sessionToken },
			body: JSON.stringify({ action, ...extra })
		});
		const body = (await r.json().catch(() => null)) as {
			message?: string;
			view?: FleetView;
			note?: string | null;
			joined?: JoinedFleet[];
		} | null;
		const view = body?.view ?? null;
		if (!r.ok)
			return {
				ok: false,
				view,
				error: body?.message ?? `Wheelhouse could not do that (${r.status}).`,
				note: '',
				joined: []
			};
		return {
			ok: true,
			view,
			error: '',
			note: body?.note ?? '',
			joined: Array.isArray(body?.joined) ? body.joined : []
		};
	} catch {
		return {
			ok: false,
			view: null,
			error: 'Wheelhouse could not be reached. Try again.',
			note: '',
			joined: []
		};
	}
}

/** Change the captain's team knowledge choices (Fleet → Knowledge): the setup as it now stands, or why not. */
export async function knowledgeChange(
	sessionToken: string,
	change: Record<string, unknown>
): Promise<{ ok: true; setup: KnowledgeSetupView } | { ok: false; error: string }> {
	try {
		const r = await fetch('/api/fleet/knowledge', {
			method: 'POST',
			headers: { 'content-type': 'application/json', [SESSION_HEADER]: sessionToken },
			body: JSON.stringify(change)
		});
		const body = (await r.json().catch(() => null)) as
			(KnowledgeSetupView & { message?: string }) | null;
		if (!r.ok || !body)
			return { ok: false, error: body?.message ?? `Wheelhouse could not save that (${r.status}).` };
		return { ok: true, setup: body };
	} catch {
		return { ok: false, error: 'Wheelhouse could not be reached. Try again.' };
	}
}
