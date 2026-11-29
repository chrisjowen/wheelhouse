/**
 * Display names for second mates. A second mate's id (`hostinger-mate`) is its
 * identity: in its home, in task ids (`task@hostinger-mate`), in Firstmate's
 * records, in URLs and in every API payload, and none of that changes. The
 * captain may give one a friendlier name for Wheelhouse to show instead; it is
 * kept in Wheelhouse's own config (server/matenames.ts), never in Firstmate's
 * registry. Wherever a name is shown its id stays one hover away.
 */

/** The longest display name kept. */
export const MATE_NAME_MAX = 40;

/** Second mate id → display name, as Wheelhouse keeps them. */
export type MateNames = Readonly<Record<string, string>>;

/** A display name as typed, made plain: one line, spaces collapsed, at most MATE_NAME_MAX long. */
export function cleanMateName(value: string): string {
	return value
		.replace(/[\p{Cc}\p{Cf}]/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MATE_NAME_MAX)
		.trim();
}

/** What a second mate is called: its display name when it has one, else its id. */
export function mateLabel(id: string, names: MateNames | null | undefined): string {
	return names?.[id] || id;
}

/** Its name for a tooltip or detail: `Hostinger box (hostinger-mate)`, or the id alone. */
export function mateTitle(id: string, names: MateNames | null | undefined): string {
	const name = names?.[id];
	return name ? `${name} (${id})` : id;
}

/** Display names as stored: an object of id → name; anything else dropped. */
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
 * Words the server wrote about a second mate (`Second mate hostinger-mate`,
 * `second mate hostinger-mate’s home`) with its display name in place of its id.
 */
export function nameMates(text: string, names: MateNames | null | undefined): string {
	if (!names) return text;
	return text.replace(/\b([Ss]econd mate) ([a-z0-9][a-z0-9-]{0,39})\b(?!-)/g, (all, lead, id) =>
		names[id] ? `${lead} ${names[id]}` : all
	);
}
