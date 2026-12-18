import { describe, expect, it, vi } from 'vitest';
import { SoftPasskey } from '../../../../../tests/helpers/fake-cloud-gateway';
import { PASSKEY_HEADER } from '$lib/stepup';

/**
 * /api/phone/decide takes a decision that needs the captain's passkey, which the TV's
 * route never does: here on this computer as it is (the page holds it), and through
 * Wheelhouse Cloud on a machine with pinned passkeys only once a pinned passkey signed
 * a challenge issued for that very answer.
 */
const RP = 'cloud.chrisjowen.net';
const ORIGIN = `https://mac-1.${RP}`;
const mac = vi.hoisted(() => ({ key: null as unknown as SoftPasskey }));
mac.key = new SoftPasskey('MacBook');
const answers = vi.hoisted(() => [] as Record<string, unknown>[]);
const cards = vi.hoisted(() => [
	{
		id: 'b:vault',
		title: 'Add the new STRIPE_TEST_KEY to the vault?',
		question: 'The payment checks need it.',
		key: 'vault',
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
vi.mock('$lib/server/cloud/local', () => ({
	cloudSettings: () => ({
		read: async () => ({
			settings: { device: { gateway: `https://${RP}`, pins: [mac.key.pin] } },
			error: null
		})
	})
}));

const { POST } = await import('./+server');

async function decide(body: unknown, headers: Record<string, string> = {}) {
	const url = new URL('http://127.0.0.1:4310/api/phone/decide');
	const res = await POST({
		url,
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'idempotency-key': 'p-1', ...headers },
			body: JSON.stringify(body)
		})
	} as unknown as Parameters<typeof POST>[0]);
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const relayed = { 'x-wheelhouse-remote': '1', 'x-wheelhouse-remote-origin': ORIGIN };

describe('a decision that needs a passkey, from the phone', () => {
	it('is taken on this computer, where there is no passkey to ask for', async () => {
		answers.length = 0;
		expect(await decide({ cardId: 'b:vault', action: 'approve' })).toMatchObject({ status: 201 });
		expect(answers).toEqual([{ cardId: 'b:vault', choice: 'approve' }]);
	});

	it('through Wheelhouse Cloud needs a pinned passkey’s signature over a challenge for that answer', async () => {
		answers.length = 0;
		const ask = await decide({ cardId: 'b:vault', action: 'approve' }, relayed);
		expect(ask).toMatchObject({ status: 403, body: { error: 'needs_passkey', rpId: RP } });
		const challenge = ask.body.challenge as string;
		const proof = JSON.stringify({
			challenge,
			assertion: mac.key.sign(challenge, ORIGIN, { rpId: RP })
		});
		// The signature stands for this answer only: a note added afterwards is another answer.
		const other = await decide(
			{ cardId: 'b:vault', action: 'approve', note: 'and the live key' },
			{ ...relayed, [PASSKEY_HEADER]: proof }
		);
		expect(other).toMatchObject({ status: 403, body: { error: 'needs_passkey' } });
		expect(answers).toEqual([]);
		const again = await decide({ cardId: 'b:vault', action: 'approve' }, relayed);
		const c2 = again.body.challenge as string;
		const ok = await decide(
			{ cardId: 'b:vault', action: 'approve' },
			{
				...relayed,
				[PASSKEY_HEADER]: JSON.stringify({
					challenge: c2,
					assertion: mac.key.sign(c2, ORIGIN, { rpId: RP })
				})
			}
		);
		expect(ok).toMatchObject({ status: 201 });
		expect(answers).toEqual([{ cardId: 'b:vault', choice: 'approve' }]);
	});

	it('is declined without one', async () => {
		answers.length = 0;
		expect(await decide({ cardId: 'b:vault', action: 'decline' }, relayed)).toMatchObject({
			status: 201
		});
		expect(answers).toEqual([
			{
				cardId: 'b:vault',
				choice: 'fix',
				note: 'Declined on my phone. Ask me what I want instead.'
			}
		]);
	});
});
