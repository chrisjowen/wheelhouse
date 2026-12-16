import { describe, expect, it, vi } from 'vitest';

/**
 * /api/tv/decide never takes a decision that needs the captain's passkey, whoever asks
 * (wheelhouse-cloud docs/screens.md, "The Wheelhouse side"): it answers 403 needs_phone,
 * and the inbox is never asked. Anything else goes to Firstmate as the inbox's answer does.
 */
const answers = vi.hoisted(() => [] as Record<string, unknown>[]);
const cards = vi.hoisted(() => [
	{
		id: 'a:merge-pr',
		title: 'Merge pull request #142?',
		question: 'Its checks are green.',
		key: 'merge-pr',
		choices: null
	},
	{
		id: 'b:vault',
		title: 'Add the new STRIPE_TEST_KEY to the vault?',
		question: 'The payment checks need it.',
		key: 'vault',
		choices: null
	},
	{
		id: 'c:wipe',
		title: 'Clean up staging',
		question: 'Drop the table users_old? This can’t be undone.',
		key: 'cleanup',
		choices: null
	}
]);
vi.mock('$lib/server/runtime', () => ({
	getRuntime: async () => ({
		configured: true,
		inbox: {
			answer: async (_key: string | null, body: Record<string, unknown>) => {
				answers.push(body);
				return { ok: true, created: true, message: { delivery: 'delivered' } };
			}
		}
	}),
	currentInbox: async () => ({ available: true, cards })
}));

const { POST } = await import('./+server');

async function decide(body: unknown, headers: Record<string, string> = {}) {
	const url = new URL('http://127.0.0.1:4310/api/tv/decide');
	const res = await POST({
		url,
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'idempotency-key': 'tv-1', ...headers },
			body: JSON.stringify(body)
		})
	} as unknown as Parameters<typeof POST>[0]);
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('a decision from the TV', () => {
	it('refuses one that touches the vault, or can’t be undone, and asks the inbox nothing', async () => {
		answers.length = 0;
		const screen = { 'x-wheelhouse-remote': '1', 'x-wheelhouse-remote-screen': 'tv-1' };
		for (const cardId of ['b:vault', 'c:wipe']) {
			for (const action of ['approve', 'decline']) {
				const r = await decide({ cardId, action }, screen);
				expect(r, `${action} ${cardId}`).toMatchObject({
					status: 403,
					body: { error: 'needs_phone' }
				});
			}
		}
		// Not from a TV either: /api/tv/ is screen-safe by construction.
		expect(await decide({ cardId: 'b:vault', action: 'approve' })).toMatchObject({ status: 403 });
		expect(answers).toEqual([]);
	});

	it('approves the rest, and declines with the captain’s note or one that says so', async () => {
		answers.length = 0;
		expect(await decide({ cardId: 'a:merge-pr', action: 'approve' })).toMatchObject({
			status: 201
		});
		expect(
			await decide({ cardId: 'a:merge-pr', action: 'decline', note: 'Not yet' })
		).toMatchObject({ status: 201 });
		expect(await decide({ cardId: 'a:merge-pr', action: 'decline' })).toMatchObject({
			status: 201
		});
		expect(answers).toEqual([
			{ cardId: 'a:merge-pr', choice: 'approve' },
			{ cardId: 'a:merge-pr', choice: 'fix', note: 'Not yet' },
			{
				cardId: 'a:merge-pr',
				choice: 'fix',
				note: 'Declined on the TV. Ask me what I want instead.'
			}
		]);
	});

	it('refuses a card that isn’t open, an unknown action, and a pick that isn’t one of its options', async () => {
		expect(await decide({ cardId: 'gone', action: 'approve' })).toMatchObject({ status: 404 });
		expect(await decide({ cardId: 'a:merge-pr', action: 'close' })).toMatchObject({ status: 400 });
		expect(await decide({ cardId: 'a:merge-pr', action: 'approve', pick: 'A' })).toMatchObject({
			status: 400
		});
	});
});
