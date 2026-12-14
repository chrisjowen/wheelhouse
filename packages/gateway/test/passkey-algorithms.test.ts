// New passkeys must be ones a machine can pin. Its own file: the passkey library decides once per
// process whether the runtime has post-quantum WebCrypto, and this test makes it say yes.
import crypto from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { Passkeys } from '../src/control/webauthn.js';
import { PASSKEY_ALGS } from '../src/protocol.js';
import type { Store } from '../src/store.js';

// Node 24's WebCrypto verifies ML-DSA-44, and the library then offers it as the first passkey
// algorithm. Answer the library's check that way on every runtime.
const original = Object.getOwnPropertyDescriptor(SubtleCrypto, 'supports');
Object.defineProperty(SubtleCrypto, 'supports', {
	configurable: true,
	writable: true,
	value: (op: string, alg: unknown) => alg === 'ML-DSA-44' || (original?.value?.call(SubtleCrypto, op, alg) ?? false)
});
afterAll(() => {
	if (original) Object.defineProperty(SubtleCrypto, 'supports', original);
	else delete (SubtleCrypto as unknown as Record<string, unknown>).supports;
});

describe('passkey registration', () => {
	it('offers only algorithms a machine can pin, even where the runtime supports ML-DSA', async () => {
		const passkeys = new Passkeys({ rpName: 'Gateway', rpId: 'gateway.example.net' } as Config, {} as Store);
		const user = { webauthn_user_id: crypto.randomBytes(16).toString('base64url'), name: 'pq' };
		const { options } = await passkeys.registrationOptions(user, [], 'bind');
		const algs = options.pubKeyCredParams.map((p) => p.alg);
		expect(algs.length).toBeGreaterThan(0);
		expect(algs.filter((alg) => !(PASSKEY_ALGS as readonly number[]).includes(alg))).toEqual([]);
	});
});
