/**
 * The retired All hands card. An older reply may still hold an empty fenced
 * `all-hands` block:
 *
 *     ```all-hands
 *     ```
 *
 * The chat shows the reply without it, so the history reads as it did. A block
 * with anything inside it shows as the code block it is. Pure, so it is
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
