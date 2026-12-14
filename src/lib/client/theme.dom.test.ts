import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BAR, theme, toggleTheme } from './theme.svelte';

/** The phone's status and navigation bars follow Wheelhouse's own theme, not only the OS's. */

const page = () => readFile(path.resolve(import.meta.dirname, '../../app.html'), 'utf8');
const bars = () =>
	[...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute('content'));

describe('the theme switch and the phone’s bars', () => {
	beforeEach(() => {
		document.head.innerHTML = `
			<meta name="theme-color" content="${BAR.dark}" media="(prefers-color-scheme: dark)">
			<meta name="theme-color" content="${BAR.light}" media="(prefers-color-scheme: light)">`;
		document.documentElement.classList.remove('dark');
		theme.dark = false;
	});
	afterEach(() => {
		document.head.innerHTML = '';
		document.documentElement.removeAttribute('style');
		localStorage.clear();
	});

	it('paints both theme-color tags, and the color-scheme, in the theme chosen', () => {
		toggleTheme();
		expect(document.documentElement.classList.contains('dark')).toBe(true);
		expect(bars()).toEqual([BAR.dark, BAR.dark]);
		expect(document.documentElement.style.colorScheme).toBe('dark');

		toggleTheme();
		expect(bars()).toEqual([BAR.light, BAR.light]);
		expect(document.documentElement.style.colorScheme).toBe('light');
	});

	it('uses the colours app.html gives the bars before first paint', async () => {
		const html = await page();
		expect(html).toContain(`content="${BAR.dark}" media="(prefers-color-scheme: dark)"`);
		expect(html).toContain(`content="${BAR.light}" media="(prefers-color-scheme: light)"`);
		expect(html).toContain(`var bar = dark ? '${BAR.dark}' : '${BAR.light}';`);
	});
});
