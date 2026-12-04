import { SESSION_HEADER } from '$lib/client/messages';
import { mateLabel, mateMention, nameMates, type MateNames } from '$lib/matenames';

/**
 * Second mates' aliases in the browser (lib/matenames.ts): set from the
 * layout's data on every page, and changed in place when the captain renames
 * one, so every card, tag and list shows the new alias at once.
 */
class MateNameStore {
	names = $state<MateNames>({});
}

export const mateNames = new MateNameStore();

/** Takes the names the server read. */
export function setMateNames(names: MateNames | null | undefined) {
	mateNames.names = names ?? {};
}

/** A second mate's name as a label: its id, then its alias (`docket · Captin Birdseye`). */
export const mateName = (id: string) => mateLabel(id, mateNames.names);

/** Its name in running words: `docket (Captin Birdseye)`. */
export const mateNameMention = (id: string) => mateMention(id, mateNames.names);

/** Server words about a second mate, with its alias after its id. */
export const withMateNames = (text: string) => nameMates(text, mateNames.names);

/** Saves an alias (empty clears it); null when saved, else why not. */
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
