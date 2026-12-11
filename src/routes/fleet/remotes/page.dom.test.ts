import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY, type CloudView } from '$lib/cloud';

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'session-token' },
		url: new URL('http://127.0.0.1:4310/fleet/remotes')
	}
}));

const { default: Page } = await import('./+page.svelte');

const now = Date.now();
const view = (o: Partial<CloudView> = {}): CloudView => ({
	schema: 'wheelhouse-cloud.v1',
	enabled: true,
	started: true,
	gateway: 'https://cloud.example.com',
	device: {
		id: 'd-1',
		name: 'Studio Mac',
		user: 'Captain',
		fingerprint: 'ABCD-EFGH-IJKL-MNOP',
		pairedAt: new Date(now - 86_400_000).toISOString(),
		passkeys: null,
		pinnedAt: null,
		pending: null
	},
	keyStore: 'the macOS Keychain (wheelhouse-cloud)',
	state: 'online',
	reason: null,
	since: new Date(now - 10 * 60_000).toISOString(),
	lastSeen: new Date(now - 5_000).toISOString(),
	sessions: [
		{
			id: '7b0c1d2e-aaaa',
			user: 'Captain',
			firstAt: new Date(now - 60_000).toISOString(),
			lastAt: new Date(now - 2_000).toISOString(),
			requests: 12
		}
	],
	viaRelay: false,
	...o
});

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((r) => setTimeout(r, 0));
		await tick();
	}
	flushSync();
};
const button = (text: string) =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const answering = (v: CloudView) =>
	vi.fn(async () => new Response(JSON.stringify({ view: v, note: null }), { status: 200 }));
const sent = (fetch: ReturnType<typeof answering>, i = 0) => {
	const [url, init] = fetch.mock.calls[i] as unknown as [string, RequestInit];
	return {
		url,
		session: (init.headers as Record<string, string>)['x-wheelhouse-session'],
		body: JSON.parse(init.body as string) as Record<string, unknown>
	};
};
const unpaired = (o: Partial<CloudView> = {}) =>
	view({
		device: null,
		state: 'off',
		enabled: false,
		started: false,
		gateway: DEFAULT_GATEWAY,
		keyStore: null,
		since: null,
		lastSeen: null,
		sessions: [],
		...o
	});
const show = (v: CloudView) => {
	app = mount(Page, { target: document.body, props: { data: { view: v } } as never });
	flushSync();
};

describe('Fleet → Remotes', () => {
	it('through the gateway, says it is already remote and links to the gateway, without the controls', () => {
		app = mount(Page, {
			target: document.body,
			props: { data: { view: null, gateway: 'https://cloud.example.com' } } as never
		});
		flushSync();
		const note = document.querySelector('[data-already-remote]')!;
		expect(note.textContent).toContain('You are already connected remotely');
		expect(note.querySelector('a')!.getAttribute('href')).toBe('https://cloud.example.com');
		expect(note.textContent).toContain('the Gateway at cloud.example.com');
		expect(document.querySelectorAll('button')).toHaveLength(0);
	});

	it('shows the machine online, since when, last seen, its fingerprint and its sessions', () => {
		show(view());
		const text = document.body.textContent ?? '';
		expect(document.querySelector('[data-state]')?.getAttribute('data-state')).toBe('online');
		expect(text).toContain('Remote control is on');
		expect(text).toContain('since 10 min ago');
		expect(document.querySelector('[data-testid="last-seen"]')?.textContent).toContain('just now');
		expect(document.querySelector('[data-testid="fingerprint"]')?.textContent).toBe(
			'ABCD-EFGH-IJKL-MNOP'
		);
		expect(text).toContain('the macOS Keychain (wheelhouse-cloud)');
		expect(text).toContain('approved by Captain');
		expect(document.querySelector('[data-testid="remotes-sessions"]')?.textContent).toMatch(
			/Captain.*just now.*12/
		);
		expect(button('Pause')).toBeDefined();
	});

	it('shows the passkeys this machine trusts to sign its sessions, with their fingerprints', () => {
		const at = new Date(now - 3_600_000).toISOString();
		show(
			view({
				device: {
					...view().device!,
					passkeys: [
						{ name: 'MacBook Touch ID', fingerprint: 'QRST-UVWX-YZ23-4567' },
						{ name: 'iPhone', fingerprint: 'AAAA-BBBB-CCCC-DDDD' }
					],
					pinnedAt: at
				}
			})
		);
		const row = document.querySelector('[data-testid="trusted-passkeys"]')!;
		expect([...row.querySelectorAll('[data-testid="passkey"]')].map((e) => e.textContent)).toEqual([
			'QRST-UVWX-YZ23-4567',
			'AAAA-BBBB-CCCC-DDDD'
		]);
		expect(row.textContent).toContain('MacBook Touch ID');
		expect(row.textContent).toContain('the gateway cannot open one on its own');
		expect(row.textContent).toContain(`Last changed ${new Date(at).toLocaleDateString()}`);
	});

	describe('a change of trusted passkeys the gateway asked for', () => {
		const pending = {
			id: 'p-0001',
			passkeys: [
				{ name: 'MacBook Touch ID', fingerprint: 'QRST-UVWX-YZ23-4567', added: false },
				{ name: 'iPhone', fingerprint: 'AAAA-BBBB-CCCC-DDDD', added: true }
			],
			removed: [{ name: 'Old key', fingerprint: 'EEEE-FFFF-GGGG-HHHH' }],
			signedBy: 'MacBook Touch ID',
			requestedAt: new Date(now - 60_000).toISOString(),
			expiresAt: new Date(now + 59 * 60_000).toISOString()
		};
		const waiting = (o: Partial<CloudView> = {}) =>
			view({
				device: {
					...view().device!,
					passkeys: [
						{ name: 'MacBook Touch ID', fingerprint: 'QRST-UVWX-YZ23-4567' },
						{ name: 'Old key', fingerprint: 'EEEE-FFFF-GGGG-HHHH' }
					],
					pending
				},
				...o
			});

		it('shows what it would trust and stop trusting, beside what the machine trusts now', () => {
			show(waiting());
			const box = document.querySelector('[data-testid="pending-pins"]')!;
			expect(box.textContent).toContain('signed with MacBook Touch ID');
			expect(
				[...box.querySelectorAll('[data-testid="proposed"]')].map((e) => e.textContent)
			).toEqual(['QRST-UVWX-YZ23-4567', 'AAAA-BBBB-CCCC-DDDD']);
			expect(box.querySelector('li:nth-child(2)')?.textContent).toMatch(/iPhone.*new/);
			expect(box.querySelector('[data-testid="removed"]')?.textContent).toBe('EEEE-FFFF-GGGG-HHHH');
			// What it trusts now stays listed above, unchanged.
			const now = [
				...document.querySelectorAll('[data-testid="trusted-passkeys"] [data-testid="passkey"]')
			].map((e) => e.textContent);
			expect(now).toEqual(['QRST-UVWX-YZ23-4567', 'EEEE-FFFF-GGGG-HHHH']);
		});

		for (const [label, action] of [
			['Approve', 'approve-pins'],
			['Reject', 'reject-pins']
		] as const) {
			it(`${label} sends the id of the change shown, with the session token`, async () => {
				const fetch = answering(view());
				vi.stubGlobal('fetch', fetch);
				show(waiting());
				(document.querySelector(`[data-testid="${action}"]`) as HTMLButtonElement).click();
				await settle();
				expect(sent(fetch)).toEqual({
					url: '/api/cloud',
					session: 'session-token',
					body: { action, id: 'p-0001' }
				});
				expect(document.querySelector('[data-testid="pending-pins"]')).toBeNull();
			});
		}
	});

	it('says a machine paired without passkeys serves any session, and how to have it check them', () => {
		show(view());
		const row = document.querySelector('[data-testid="trusted-passkeys"]')!;
		expect(row.textContent).toContain('Not checked on this machine');
		expect(row.textContent).toContain('serves any session the gateway opens');
		expect(row.querySelector('[data-testid="passkey"]')).toBeNull();
	});

	it('says every session is refused when the trusted passkeys cannot be read', () => {
		show(view({ device: { ...view().device!, passkeys: [] } }));
		expect(document.querySelector('[data-testid="trusted-passkeys"]')?.textContent).toContain(
			'refuses every session'
		);
	});

	it('is paused until resumed: Resume, with the session token, turns it on', async () => {
		const fetch = answering(view({ state: 'connecting', since: null }));
		vi.stubGlobal('fetch', fetch);
		show(view({ started: false, state: 'off', since: null }));
		expect(document.querySelector('[data-testid="remote-state"]')?.textContent).toBe(
			'Remote control is paused'
		);
		expect(document.body.textContent).toContain(
			'nothing reaches this machine until you press Resume'
		);
		button('Resume')!.click();
		await settle();
		expect(sent(fetch)).toEqual({
			url: '/api/cloud',
			session: 'session-token',
			body: { action: 'start' }
		});
		expect(document.body.textContent).toContain('Remote control is connecting');
		expect(button('Pause')).toBeDefined();
	});

	it('pauses it, dashing the map', async () => {
		const fetch = answering(view({ enabled: false, started: false, state: 'off', since: null }));
		vi.stubGlobal('fetch', fetch);
		show(view());
		expect(
			document.querySelector('[data-testid="remotes-map"]')?.getAttribute('data-off')
		).toBeNull();
		button('Pause')!.click();
		await settle();
		expect(sent(fetch).body).toEqual({ action: 'stop' });
		expect(button('Resume')).toBeDefined();
		expect(document.querySelector('[data-testid="remotes-map"]')?.getAttribute('data-off')).toBe(
			'true'
		);
	});

	it('sends a Mac not connected yet to Membership, with no Start of its own', () => {
		show(unpaired());
		expect(document.querySelector('[data-testid="remote-state"]')?.textContent).toBe(
			'This Mac is not connected yet'
		);
		expect(document.querySelector('[data-testid="remotes-connect"]')!.getAttribute('href')).toBe(
			'/fleet'
		);
		expect(button('Start')).toBeUndefined();
		expect(button('Resume')).toBeUndefined();
		expect(document.body.textContent).toContain('connect it in Fleet → Membership');
	});

	it('still shows a pairing started elsewhere by its code, with Cancel', () => {
		show(
			unpaired({
				pairing: {
					gateway: DEFAULT_GATEWAY,
					verificationUri: `${DEFAULT_GATEWAY}/pair`,
					userCode: 'BCDF-GHJK',
					fingerprint: 'WXYZ-1234-ABCD-5678',
					expiresAt: new Date(now + 600_000).toISOString(),
					error: null
				}
			})
		);
		expect(document.querySelector('[data-testid="pair-code"]')?.textContent).toBe('BCDF-GHJK');
		expect(document.querySelector('[data-testid="pair-fingerprint"]')?.textContent).toBe(
			'WXYZ-1234-ABCD-5678'
		);
		expect(document.querySelector('[data-testid="remote-state"]')?.textContent).toBe(
			'Waiting for approval'
		);
		expect(button('Cancel')).toBeDefined();
	});

	it('says why a pairing ended', () => {
		show(
			unpaired({
				pairing: {
					gateway: DEFAULT_GATEWAY,
					verificationUri: `${DEFAULT_GATEWAY}/pair`,
					userCode: '',
					fingerprint: 'WXYZ',
					expiresAt: new Date(now).toISOString(),
					error: 'The pairing was denied on the gateway. Nothing was paired.'
				}
			})
		);
		expect(document.body.textContent).toContain('The pairing was denied on the gateway');
		expect(document.querySelector('[data-testid="pairing"]')).toBeNull();
	});

	it('shows the gateway, changed only in Membership', () => {
		show(unpaired({ gateway: 'https://gw.example.org' }));
		expect(document.querySelector('input[type="url"]')).toBeNull();
		expect(document.querySelector('[data-testid="gateway"]')!.textContent?.trim()).toBe(
			'https://gw.example.org'
		);
		expect(
			document.querySelector('[data-testid="gateway-from-overview"] a')!.getAttribute('href')
		).toBe('/fleet');
	});

	it('revokes only after a second click', async () => {
		const fetch = answering(unpaired());
		vi.stubGlobal('fetch', fetch);
		show(view());
		expect(document.querySelector('input[type="url"]')).toBeNull();
		button('Revoke…')!.click();
		flushSync();
		expect(fetch).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain('removes this machine on the gateway');
		(document.querySelector('[data-testid="confirm-disconnect"]') as HTMLButtonElement).click();
		await settle();
		expect(sent(fetch).body).toEqual({ action: 'disconnect' });
		expect(document.body.textContent).toContain('This Mac is not connected yet');
		expect(button('Revoke…')).toBeUndefined();
	});

	it('sends a machine the gateway removed to Membership to connect again', () => {
		show(
			unpaired({
				enabled: true,
				started: true,
				state: 'not-paired',
				reason: 'This machine was removed on the gateway (4403).'
			})
		);
		expect(document.querySelector('[data-testid="remote-state"]')?.textContent).toBe(
			'This Mac is not connected yet'
		);
		expect(button('Pause')).toBeUndefined();
		expect(document.querySelector('[data-testid="remotes-reason"]')?.textContent).toContain(
			'removed on the gateway (4403)'
		);
		expect(document.querySelector('[data-testid="remotes-connect"]')).not.toBeNull();
	});

	it('shows why the connector stopped', () => {
		show(
			view({
				state: 'stopped',
				reason: 'Another connection with this machine’s key replaced this one (4409).',
				since: null
			})
		);
		expect(document.body.textContent).toContain('Remote control stopped');
		expect(document.querySelector('[data-testid="remotes-reason"]')?.textContent).toContain(
			'replaced this one (4409)'
		);
	});
});
