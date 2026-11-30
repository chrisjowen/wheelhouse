import { programName } from '../soundings/parse';

/**
 * Everything the Monitor reads from a process, a file or tmux is untrusted
 * text. This turns it into text that is safe to show: control and direction
 * characters removed, secrets masked, length capped. The page shows the result
 * as plain text (never as HTML); this is a second line of defence, not the
 * first.
 *
 * It is stricter than Soundings' own masking (soundings/mask.ts), on purpose:
 * the Monitor shows every command line below every Claude session on the page
 * itself, so it masks the value of anything named like a secret, every
 * `NAME=value` written like an environment variable and every `--settings`
 * argument (a JSON blob that can hold hooks, environment values and keys),
 * and it errs on the side of masking (`--max-tokens 100` is masked too).
 */

/** Control characters, bidi overrides and zero-width characters, which can hide or reorder text. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Regexes run on at most this much of a command line. */
const MAX_INPUT = 8000;
export const MAX_COMMAND = 160;
const MASK = '***';

/** Cut `text` to at most `max` characters, ending in an ellipsis, never inside a surrogate pair. */
export function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	let end = Math.max(0, max - 1);
	const last = text.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end -= 1;
	return `${text.slice(0, end)}…`;
}

/** A value from outside as one line of plain text of at most `max` characters; '' for anything that is not text. */
export function cleanText(value: unknown, max = 200): string {
	if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
	if (typeof value !== 'string') return '';
	const text = value.slice(0, MAX_INPUT).replace(UNSAFE_CHARS, ' ').replace(/\s+/g, ' ').trim();
	return truncate(text, max);
}

/** Words that name a secret. A name that contains one has its value masked. */
const SECRET =
	'(?:token|secret|pass(?:w(?:or)?d|phrase)?|pwd|key|authorization|bearer|credential|cookie)';
const NAME = `[\\w.-]*${SECRET}[\\w.-]*`;
const VALUE = `"[^"]*"|'[^']*'|\\S+`;

/** Shapes of well-known credentials, masked wherever they appear. */
const TOKEN_SHAPES = [
	/\bsk-[A-Za-z0-9_-]{16,}/g,
	/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g
];

/**
 * Remove every `--settings` argument: a JSON blob can hold hooks, environment
 * values and keys, and a session is described by `claude --resume <id>` anyway.
 * The blob is skipped by brace matching (ps does not keep the shell's quoting);
 * one that ps cut short runs to the end of the line.
 */
function stripSettings(text: string): string {
	const flag = /--settings(?:=|\s+)/g;
	let out = '';
	let from = 0;
	let m: RegExpExecArray | null;
	while ((m = flag.exec(text)) !== null) {
		if (m.index < from) continue;
		let i = m.index + m[0].length;
		const open = text[i];
		if (open === '{' || open === '[') {
			let depth = 0;
			let quote = '';
			for (; i < text.length; i++) {
				const c = text[i];
				if (quote) {
					if (c === '\\') i++;
					else if (c === quote) quote = '';
				} else if (c === '"') quote = c;
				else if (c === '{' || c === '[') depth++;
				else if (c === '}' || c === ']') {
					depth--;
					if (depth === 0) {
						i++;
						break;
					}
				}
			}
		} else if (open === '"' || open === "'") {
			const close = text.indexOf(open, i + 1);
			i = close === -1 ? text.length : close + 1;
		} else {
			while (i < text.length && !/\s/.test(text[i])) i++;
		}
		out += `${text.slice(from, m.index)}--settings <redacted>`;
		from = i;
		flag.lastIndex = i;
	}
	return out + text.slice(from);
}

/**
 * A command line with secrets masked: the value after a flag or name that
 * says token, secret, password, key, authorization, bearer (and kin), any
 * NAME=value assignment written like an environment variable, credentials in
 * URLs, well-known token shapes, and any `--settings` blob.
 */
export function redactCommand(command: unknown): string {
	let s = cleanText(command, MAX_INPUT);
	s = stripSettings(s);
	s = s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, `$1${MASK}@`);
	for (const shape of TOKEN_SHAPES) s = s.replace(shape, MASK);
	s = s.replace(
		/\b(authorization)\b(?:\s*[:=]\s*|\s+)(?:(?:bearer|basic|token)\s+)?\S+/gi,
		`$1: ${MASK}`
	);
	s = s.replace(/\b(bearer)(\s+)[A-Za-z0-9._~+/=-]{6,}/gi, `$1$2${MASK}`);
	// NAME=value written like an environment variable: never shown.
	s = s.replace(new RegExp(`(^|\\s)([A-Z_][A-Z0-9_]*)=(?:${VALUE})?`, 'g'), `$1$2=${MASK}`);
	// --flag=value and name=value where the name says secret.
	s = s.replace(new RegExp(`((?:^|\\s)-{0,2}${NAME})=(?:${VALUE})?`, 'gi'), `$1=${MASK}`);
	// --flag value where the flag says secret (but not when the next word is another flag).
	s = s.replace(new RegExp(`(\\s-{1,2}${NAME})\\s+(?!-)(?:${VALUE})`, 'gi'), `$1 ${MASK}`);
	// user:password after curl's or wget's -u, --user and --proxy-user.
	s = s.replace(/(\s(?:-u|--user|--proxy-user)(?:=|\s+))([^\s:]+):\S+/g, `$1$2:${MASK}`);
	// Programs that take a password with a short flag: mysql -phunter2, sshpass -p hunter2, openssl -k hunter2.
	const program = programName(s);
	if (/^(?:mysql|mysqldump|mysqladmin|mariadb|mariadb-dump)$/.test(program))
		s = s.replace(/(\s-p)(?=\S)\S+/g, `$1${MASK}`);
	if (program === 'sshpass') s = s.replace(/(\s-p)\s*(?!-)\S+/g, `$1 ${MASK}`);
	if (program === 'openssl') s = s.replace(/(\s-[kK])\s+(?!-)\S+/g, `$1 ${MASK}`);
	// A bare word that says secret, then its value: "password hunter2", "token: abc".
	s = s.replace(
		/\b(token|secret|passw(?:or)?d|key|bearer)(\s*:\s*|\s+)(?!\*\*\*|-)(?:"[^"]*"|'[^']*'|\S+)/gi,
		`$1$2${MASK}`
	);
	return s;
}

/** A command line as the page shows it: redacted first, then cut to `max` characters. */
export function shortCommand(command: unknown, max = MAX_COMMAND): string {
	return truncate(redactCommand(command), max);
}

/** The executable's name: the first word's last path segment. */
export function executableName(command: unknown): string {
	return truncate(programName(cleanText(command, 400)) || '?', 60);
}
