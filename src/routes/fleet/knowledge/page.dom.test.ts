import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeView } from '$lib/knowledge';

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'test-session', features: { fleet: true } },
		url: new URL('http://127.0.0.1:4310/fleet/knowledge')
	}
}));
vi.mock('$app/navigation', () => ({ invalidate: vi.fn(async () => {}) }));

const { default: Knowledge } = await import('./+page.svelte');

/**
 * Fleet → Knowledge: each team's Docket with the MCP server Firstmate and its crews reach it
 * through and what they may do there, or why there is none. Never a token.
 */

const view = (o: Partial<KnowledgeView> = {}): KnowledgeView => ({
	state: 'connected',
	gateway: 'https://fleetyard.io',
	online: true,
	teams: [],
	withdrawn: [],
	receivedAt: new Date().toISOString(),
	registration: { at: new Date().toISOString(), servers: [], error: null },
	...o
});

let app: ReturnType<typeof mount> | null = null;
function open(knowledge: KnowledgeView) {
	app = mount(Knowledge, {
		target: document.body,
		props: { data: { knowledge, membership: null } } as never
	});
	flushSync();
}
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

describe('Fleet → Knowledge', () => {
	it('lists each team with its MCP server and what crews may do there', () => {
		open(
			view({
				teams: [
					{
						slug: 'payments',
						name: 'Payments squad',
						role: 'owner',
						scopes: ['knowledge:read', 'knowledge:write'],
						server: 'docket-payments',
						refreshAt: new Date(Date.now() + 1_800_000).toISOString(),
						expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
						expired: false
					}
				]
			})
		);
		const state = document.querySelector('[data-testid="knowledge-state"]')!;
		expect(state.getAttribute('data-state')).toBe('connected');
		expect(state.textContent).toContain('Connected');
		expect(state.textContent).toContain('Online through fleetyard.io');
		const team = document.querySelector('[data-testid="knowledge-team"]')!;
		expect(team.textContent).toContain('Payments squad');
		expect(team.textContent).toContain('docket-payments');
		expect(team.querySelectorAll('[aria-label="Allowed"]')).toHaveLength(2);
		expect(team.querySelectorAll('[aria-label="Not allowed"]')).toHaveLength(2);
	});

	it('says when the captain is in no team with Knowledge', () => {
		open(view({ state: 'not-in-team' }));
		expect(document.querySelector('[data-testid="knowledge-state"]')!.textContent).toContain(
			'You are in no team with Knowledge'
		);
		expect(document.querySelector('[data-testid="knowledge-teams"]')).toBeNull();
	});

	it('says when access was taken away, and which teams', () => {
		open(
			view({
				state: 'removed',
				online: false,
				withdrawn: [{ slug: 'payments', name: 'Payments squad', at: new Date().toISOString() }]
			})
		);
		expect(document.querySelector('[data-testid="knowledge-state"]')!.textContent).toContain(
			'Access removed'
		);
		expect(document.querySelector('[data-testid="knowledge-online"]')!.textContent).toContain(
			'Not connected now'
		);
		expect(document.querySelector('[data-testid="knowledge-withdrawn"]')!.textContent).toContain(
			'Payments squad'
		);
	});

	it('shows trouble registering with Claude Code', () => {
		open(
			view({
				registration: {
					at: new Date().toISOString(),
					servers: [],
					error: 'Claude Code is not installed here'
				}
			})
		);
		expect(
			document.querySelector('[data-testid="knowledge-registration-error"]')!.textContent
		).toContain('not installed');
	});
});
