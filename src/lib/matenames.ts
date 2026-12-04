/**
 * Aliases for second mates. A second mate's id (`docket`) is its real name: in
 * its home, in task ids (`task@docket`), in Firstmate's records, in URLs and in
 * every API payload, and none of that changes. The captain may give one an
 * alias (Rename); it is kept in Wheelhouse's own config (server/matenames.ts),
 * never in Firstmate's registry. Wherever Wheelhouse names a second mate the
 * real name leads and the alias follows it (`docket · Captin Birdseye`), so the
 * real name always finds it and its work.
 */

/** The longest alias kept. */
export const MATE_NAME_MAX = 40;

/** Second mate id → alias, as Wheelhouse keeps them. */
export type MateNames = Readonly<Record<string, string>>;

/** An alias as typed, made plain: one line, spaces collapsed, at most MATE_NAME_MAX long. */
export function cleanMateName(value: string): string {
	return value
		.replace(/[\p{Cc}\p{Cf}]/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MATE_NAME_MAX)
		.trim();
}

/** A second mate's name as a label: its id, then its alias when it has one (`docket · Captin Birdseye`). */
export function mateLabel(id: string, names: MateNames | null | undefined): string {
	const alias = names?.[id];
	return alias ? `${id} · ${alias}` : id;
}

/** Its name in running words: `docket (Captin Birdseye)`, or the id alone. */
export function mateMention(id: string, names: MateNames | null | undefined): string {
	const alias = names?.[id];
	return alias ? `${id} (${alias})` : id;
}

/** Aliases as stored: an object of id → name; anything else dropped. */
export function parseMateNames(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [id, v] of Object.entries(raw)) {
		if (typeof v !== 'string') continue;
		const name = cleanMateName(v);
		if (name && name !== id) out[id] = name;
	}
	return out;
}

/**
 * Words the server wrote about a second mate (`Second mate docket`, `second mate
 * docket’s home`) with its alias after its id: `Second mate docket (Captin Birdseye)`.
 */
export function nameMates(text: string, names: MateNames | null | undefined): string {
	if (!names) return text;
	return text.replace(/\b([Ss]econd mate) ([a-z0-9][a-z0-9-]{0,39})\b(?!-)/g, (all, lead, id) =>
		names[id] ? `${lead} ${mateMention(id, names)}` : all
	);
}
