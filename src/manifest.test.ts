import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** Wheelhouse installed as an app: the page names its manifest, and every icon is there. */

const root = path.resolve(import.meta.dirname, '..');
const asset = (href: string) =>
	path.join(root, 'static', href.replace(/^(%sveltekit\.assets%)?\//, ''));
const html = () => readFile(path.join(root, 'src/app.html'), 'utf8');
const manifest = async () =>
	JSON.parse(await readFile(path.join(root, 'static/manifest.webmanifest'), 'utf8'));

/** A PNG's width and height, from its IHDR chunk. */
async function pngSize(file: string): Promise<[number, number]> {
	const b = await readFile(file);
	expect(b.subarray(1, 4).toString()).toBe('PNG');
	return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('the web app manifest', () => {
	it('is linked from the page with credentials, and a home-screen icon for iOS', async () => {
		const page = await html();
		const link = page.match(/<link\s+rel="manifest"[^>]*>/)?.[0] ?? '';
		const href = link.match(/href="([^"]+)"/)?.[1];
		const touch = page.match(/<link rel="apple-touch-icon" href="([^"]+)"/)?.[1];
		expect(href).toBeTruthy();
		// A remote's sign-in cookie must go with it, or the manifest is refused there.
		expect(link).toContain('crossorigin="use-credentials"');
		expect(await pngSize(asset(touch!))).toEqual([180, 180]);
		JSON.parse(await readFile(asset(href!), 'utf8'));
	});

	it('opens standalone at the home page, scoped to the whole of Wheelhouse', async () => {
		const m = await manifest();
		expect(m).toMatchObject({
			name: 'Wheelhouse',
			short_name: 'Wheelhouse',
			display: 'standalone'
		});
		for (const at of ['http://127.0.0.1:5173', 'https://ship.fleet.example']) {
			const url = new URL('/manifest.webmanifest', at);
			expect(new URL(m.start_url, url).href).toBe(new URL('/', at).href);
			expect(new URL(m.scope, url).href).toBe(new URL('/', at).href);
			expect(new URL(m.id, url).href).toBe(new URL('/', at).href);
		}
	});

	it('has the dark theme’s colours, as the page’s dark theme-color', async () => {
		const m = await manifest();
		const page = await html();
		expect(page).toContain(
			`<meta name="theme-color" content="${m.theme_color}" media="(prefers-color-scheme: dark)" />`
		);
		expect(page).toMatch(
			/<meta name="theme-color" content="#[0-9a-f]{6}" media="\(prefers-color-scheme: light\)"/
		);
		expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/);
	});

	it('has an icon and a maskable icon at 192 and 512, each at the size it says', async () => {
		const m = await manifest();
		const icons = m.icons as { src: string; sizes: string; purpose: string }[];
		for (const purpose of ['any', 'maskable'])
			expect(icons.filter((i) => i.purpose === purpose).map((i) => i.sizes)).toEqual([
				'192x192',
				'512x512'
			]);
		for (const icon of icons) {
			const [w, h] = icon.sizes.split('x').map(Number);
			expect(await pngSize(asset(icon.src))).toEqual([w, h]);
		}
	});
});

describe('the offline page', () => {
	it('stands on its own: no script, style or font from anywhere else', async () => {
		const page = await readFile(path.join(root, 'static/offline.html'), 'utf8');
		expect(page).toContain('<title>Wheelhouse');
		expect(page).not.toMatch(/<script[^>]+src=|<link[^>]+stylesheet|@import|url\(/);
	});
});
