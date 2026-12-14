// `whc-connector portal`'s own arg parsing (src/connector/portal-args.ts): only `--writer NAME` is a
// flag, so a question's own words are never mistaken for one, even when they start with `--`.
import { describe, expect, it } from 'vitest';
import { portalArgs } from '../src/connector/portal-args.js';

describe('portal command args', () => {
	it('keeps every word of a free-text question, including ones that start with --', () => {
		expect(portalArgs(['ask', 'payments', 'what', 'does', '--verbose', 'mode', 'do?'])).toEqual(['ask', 'payments', 'what', 'does', '--verbose', 'mode', 'do?']);
	});

	it('strips --writer and the value right after it, wherever it sits', () => {
		expect(portalArgs(['file', 'payments', 'facts.json', '--writer', 'firstmate (codex)'])).toEqual(['file', 'payments', 'facts.json']);
		expect(portalArgs(['--writer', 'firstmate (codex)', 'file', 'payments', 'facts.json'])).toEqual(['file', 'payments', 'facts.json']);
	});

	it('drops a trailing --writer with no value after it, rather than eating the next word', () => {
		expect(portalArgs(['show', 'payments', '--writer'])).toEqual(['show', 'payments']);
	});
});
