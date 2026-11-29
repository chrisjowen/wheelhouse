import { error, json } from '@sveltejs/kit';
import { readMateNames, saveMateName } from '$lib/server/matenames';
import type { RequestHandler } from './$types';

/**
 * A second mate's display name in Wheelhouse (lib/server/matenames.ts). Its id,
 * and everything Firstmate keeps, stay as they are. GET: every saved name.
 * PUT `{name}` sets this one's; an empty name, or DELETE, clears it. Both answer
 * every name after the change.
 */

const NO_STORE = { headers: { 'cache-control': 'no-store' } };

export const GET: RequestHandler = async () => json({ names: await readMateNames() }, NO_STORE);

async function save(id: string, name: string) {
	try {
		return json({ names: await saveMateName(id, name) }, NO_STORE);
	} catch (e) {
		error(400, (e as Error).message);
	}
}

export const PUT: RequestHandler = async ({ params, request }) => {
	const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
	if (typeof body?.name !== 'string') error(400, 'Expected {name}.');
	return save(params.id, body.name);
};

export const DELETE: RequestHandler = async ({ params }) => save(params.id, '');
