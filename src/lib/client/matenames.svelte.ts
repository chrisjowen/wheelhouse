import { SESSION_HEADER } from '$lib/client/messages';
import { mateLabel, mateTitle, nameMates, type MateNames } from '$lib/matenames';

/**
 * Second mates' display names in the browser (lib/matenames.ts): set from the
 * layout's data on every page, and changed in place when the captain renames
 * one, so every card, tag and list shows the new name at once.
 */
class MateNameStore {
	names = $state<MateNames>({});
}

export const mateNames = new MateNameStore();

/** Takes the names the server read. */
export function setMateNames(names: MateNames | null | undefined) {
	mateNames.names = names ?? {};
}

/** What a second mate is called: its display name, else its id. */
export const mateName = (id: string) => mateLabel(id, mateNames.names);

/** Its name and id together, for a tooltip: `Hostinger box (hostinger-mate)`. */
export const mateNameTitle = (id: string) => mateTitle(id, mateNames.names);

/** Server words about a second mate, with its display name for its id. */
export const withMateNames = (text: string) => nameMates(text, mateNames.names);

/** Saves a display name (empty clears it); null when saved, else why not. */
export async function renameMate(
	sessionToken: string,
	id: string,
	name: string
): Promise<string | null> {
	try {
		const r = await fetch(`/api/second-mates/${encodeURIComponent(id)}/name`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json', [SESSION_HEADER]: sessionToken },
			body: JSON.stringify({ name })
		});
		const body = (await r.json().catch(() => null)) as {
			names?: MateNames;
			message?: string;
		} | null;
		if (!r.ok || !body?.names)
			return body?.message ?? `Wheelhouse could not save it (${r.status}).`;
		mateNames.names = body.names;
		return null;
	} catch {
		return 'Wheelhouse could not be reached. Try again.';
	}
}
