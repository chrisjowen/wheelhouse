import { afterEach, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ simplePhoneView: false }));
vi.mock('$lib/server/features', () => ({ featureSettings: async () => ({ ...flags }) }));
vi.mock('$lib/server/runtime', () => ({ loadSlots: async () => ({}) }));

const { load } = await import('./+page.server');

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const open = (path: string, choice?: string) =>
	load({
		request: new Request(`http://127.0.0.1:4310${path}`, { headers: { 'user-agent': IPHONE } }),
		cookies: { get: () => choice },
		url: new URL(`http://127.0.0.1:4310${path}`),
		untrack: <T>(fn: () => T) => fn()
	} as never);

afterEach(() => {
	flags.simplePhoneView = false;
});

describe('/ on a phone', () => {
	it('opens the full Wheelhouse while the simple phone view is off', async () => {
		await expect(open('/')).resolves.toMatchObject({ slots: {} });
		await expect(open('/?task=wh-1')).resolves.toMatchObject({ slots: {} });
	});

	it('opens the simple view while it is on, unless the phone chose the full Wheelhouse', async () => {
		flags.simplePhoneView = true;
		await expect(open('/')).rejects.toMatchObject({ status: 307, location: '/m' });
		await expect(open('/', 'full')).resolves.toMatchObject({ slots: {} });
	});
});
