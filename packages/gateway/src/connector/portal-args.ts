// `whc-connector portal`'s own args, less `--writer NAME` (its one flag): everything else is
// positional, free text included, so a question with a word starting with `--` is kept whole.
export function portalArgs(rest: string[]): string[] {
	const positional: string[] = [];
	for (let i = 0; i < rest.length; i++) {
		if (rest[i] === '--writer') i++;
		else positional.push(rest[i]!);
	}
	return positional;
}
