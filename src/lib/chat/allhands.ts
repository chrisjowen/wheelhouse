/**
 * Firstmate showing the captain the whole crew in the chat. A reply may hold an
 * empty fenced `all-hands` block:
 *
 *     ```all-hands
 *     ```
 *
 * The chat shows the reply without the block and, under it, the All hands card
 * (AllHandsCard.svelte): every crew mustered with its captain, each crewmember
 * posed from its work, whoever needs the captain jumping, kept live from the
 * fleet rather than frozen at the moment it was asked. A block with anything
 * inside it is not the card, and shows as the code block it is. Pure, so it is
 * unit-tested.
 */

const BLOCK = /^```all-hands[ \t]*\r?\n(?:[ \t]*\r?\n)*```[ \t]*$/gm;

/** A reply's words without its `all-hands` blocks, and whether it held one. */
export function allHands(text: string): { words: string; shown: boolean } {
	if (!text.includes('```all-hands')) return { words: text, shown: false };
	let shown = false;
	const words = text.replace(BLOCK, () => {
		shown = true;
		return '';
	});
	return shown ? { words: words.replace(/\n{3,}/g, '\n\n').trim(), shown } : { words: text, shown };
}
