import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import {
	emptyKnowledgePrefs,
	setupSteps,
	summariseUsage,
	type KnowledgePrefs,
	type KnowledgeSetupView,
	type KnowledgeTeamView,
	type KnowledgeView
} from '$lib/knowledge';
import type { PortalResult, PortalTeam } from '$lib/portal';

const { default: Knowledge } = await import('./+page.svelte');

/**
 * Fleet → Knowledge: the team this ship works for and whether its knowledge works: one
 * next step, the setup as a checklist, the teams with their dev portals, the last week's
 * usage and the connection.
 */

const team = (slug: string, name: string, scopes = ['knowledge:read']): KnowledgeTeamView => ({
	slug,
	name,
	role: 'owner',
	scopes,
	server: `docket-${slug}`,
	refreshAt: '2026-12-05T10:30:00Z',
	expiresAt: '2099-12-05T11:00:00Z',
	expired: false
});
const connected = (teams: KnowledgeTeamView[]): KnowledgeView => ({
	state: 'connected',
	gateway: 'https://fleetyard.io',
	online: true,
	teams,
	withdrawn: [],
	receivedAt: '2026-12-05T10:00:00Z',
	registration: null
});
function setupOf(
	view: KnowledgeView,
	prefs: KnowledgePrefs = emptyKnowledgePrefs()
): KnowledgeSetupView {
	const usage = summariseUsage(
		[{ at: new Date().toISOString(), team: 'core', kind: 'search', outcome: 'miss' }],
		new Date(Date.now() - 7 * 86_400_000)
	);
	return {
		view,
		prefs,
		usage,
		steps: setupSteps(view, prefs, usage),
		team: view.teams.find((t) => t.slug === prefs.worksFor) ?? view.teams[0] ?? null
	};
}
const portal = (teams: { slug: string; name: string }[]): PortalResult<PortalTeam[]> => ({
	ok: true,
	value: teams.map((t) => ({ ...t, access: 'owner', docket: 'ready', portal: null }))
});

let app: ReturnType<typeof mount> | null = null;
function open(data: Record<string, unknown>) {
	app = mount(Knowledge, {
		target: document.body,
		props: { data: { filingOff: null, knowledge: null, ...data } } as never
	});
	flushSync();
}
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

describe('Fleet → Knowledge', () => {
	it('opens on the one next step, with the setup as a checklist', () => {
		const view = connected([team('core', 'Core Wheelhouse'), team('test', 'Test')]);
		open({ knowledge: setupOf(view), teams: portal(view.teams) });
		expect(byTestId('knowledge-title')?.textContent).toContain('Team knowledge');
		expect(byTestId('knowledge-progress')?.textContent).toContain('0 of 5 done');
		const next = byTestId('knowledge-next')!;
		expect(next.textContent).toContain('Your team');
		expect(byTestId('knowledge-next-open')?.getAttribute('href')).toBe(
			'/fleet/knowledge/setup?step=team'
		);
		const steps = [...byTestId('knowledge-checklist')!.querySelectorAll('li')];
		expect(steps.map((li) => li.dataset.state)).toEqual([
			'todo',
			'blocked',
			'todo',
			'todo',
			'blocked'
		]);
	});

	it('marks the team this ship works for and links each dev portal', () => {
		const view = connected([team('core', 'Core Wheelhouse'), team('test', 'Test')]);
		open({
			knowledge: setupOf(view, { ...emptyKnowledgePrefs(), worksFor: 'test' }),
			teams: portal(view.teams)
		});
		const list = byTestId('portal-teams')!;
		const rows = [...list.querySelectorAll('li')];
		expect(rows[1].querySelector('[data-testid="works-for"]')).not.toBeNull();
		expect(rows[0].querySelector('[data-testid="works-for"]')).toBeNull();
		expect(list.querySelector('a')?.getAttribute('href')).toBe('/fleet/knowledge/core');
	});

	it('shows whether crews use it, in amber when searches found nothing', () => {
		const view = connected([team('core', 'Core Wheelhouse')]);
		open({ knowledge: setupOf(view), teams: portal(view.teams) });
		const usage = byTestId('knowledge-usage')!;
		expect(usage.textContent).toContain('Search');
		expect(usage.textContent).toContain('found nothing');
		expect(usage.querySelector('[data-need="true"]')?.textContent).toContain('Answered');
	});

	it('opens the connection when this ship reaches no team, with why', () => {
		const view: KnowledgeView = {
			...connected([]),
			state: 'waiting',
			online: false,
			receivedAt: null
		};
		open({ knowledge: setupOf(view), teams: portal([]) });
		const state = byTestId('knowledge-state') as HTMLDetailsElement;
		expect(state.dataset.state).toBe('waiting');
		expect(state.open).toBe(true);
		expect(state.textContent).toContain('remote access');
		expect(byTestId('knowledge-checklist')?.querySelector('li')?.dataset.state).toBe('blocked');
	});

	it('says when the captain has no team with a dev portal', () => {
		open({ knowledge: setupOf(connected([])), teams: { ok: true, value: [] } });
		expect(document.body.textContent).toContain(
			'You’re in a fleet, but on no team with a dev portal yet.'
		);
		expect(byTestId('portal-teams')).toBeNull();
	});

	it('shows a plain error when the gateway cannot return the teams', () => {
		open({
			knowledge: setupOf(connected([])),
			teams: { ok: false, status: 503, message: 'The gateway could not answer.' }
		});
		const error = byTestId('portal-error');
		expect(error?.getAttribute('role')).toBe('alert');
		expect(error?.textContent).toContain('The gateway could not answer.');
	});
});
