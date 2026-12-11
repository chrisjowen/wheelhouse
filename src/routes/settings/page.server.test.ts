import { describe, expect, it } from 'vitest';
import { load } from './+page.server';

describe('/settings redirect', () => {
	it('opens on its first page, Firstmate', async () => {
		await expect(load({} as never)).rejects.toMatchObject({
			status: 307,
			location: '/settings/firstmate'
		});
	});
});
