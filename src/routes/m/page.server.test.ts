import { afterEach, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ simplePhoneView: false }));
vi.mock('$lib/server/features', () => ({ featureSettings: async () => ({ ...flags }) }));
vi.mock('$lib/server/tvroute', () => ({ currentTv: async () => ({ tasks: [] }) }));
vi.mock('$lib/server/stepup', () => ({ stepupKeys: async () => null }));

const { load } = await import('./+page.server');

const open = () => load({ request: new Request('http://127.0.0.1:4310/m') } as never);

afterEach(() => {
	flags.simplePhoneView = false;
});

describe('/m', () => {
	it('opens the full Wheelhouse while the simple phone view is off', async () => {
		await expect(open()).rejects.toMatchObject({ status: 307, location: '/' });
	});

	it('is the simple view while it is on', async () => {
		flags.simplePhoneView = true;
		await expect(open()).resolves.toEqual({ tv: { tasks: [] }, passkey: false });
	});
});
