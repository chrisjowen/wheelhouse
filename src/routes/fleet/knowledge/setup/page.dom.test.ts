import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import {
	emptyKnowledgePrefs,
	setupSteps,
	summariseUsage,
	type KnowledgePrefs,
	type KnowledgeSetupStep,
	type KnowledgeSetupView,
	type KnowledgeTeamView,
	type KnowledgeView
} from '$lib/knowledge';

const { default: Setup } = await import('./+page.svelte');

/** Fleet → Knowledge → Set up: one step a page, each saying what it does and what it waits on. */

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
function setupOf(
	teams: KnowledgeTeamView[],
	prefs: KnowledgePrefs = emptyKnowledgePrefs()
): KnowledgeSetupView {
	const view: KnowledgeView = {
		state: 'connected',
		gateway: 'https://fleetyard.io',
		online: true,
		teams,
		withdrawn: [],
		receivedAt: null,
		registration: null
	};
	const usage = summariseUsage([], new Date(0));
	return {
		view,
		prefs,
		usage,
		steps: setupSteps(view, prefs, usage),
		team: teams.find((t) => t.slug === prefs.worksFor) ?? teams[0] ?? null
	};
}
const projects = [
	{ id: 'wheelhouse', name: 'wheelhouse', description: 'The web UI' },
	{ id: 'cloud', name: 'Fleetyard', description: null }
];

let app: ReturnType<typeof mount> | null = null;
function open(
	step: KnowledgeSetupStep,
	knowledge: KnowledgeSetupView,
	extra: Record<string, unknown> = {}
) {
	app = mount(Setup, {
		target: document.body,
		props: {
			data: { step, knowledge, projects, filingOff: null, membership: null, ...extra }
		} as never
	});
	flushSync();
}
const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

describe('Fleet → Knowledge → Set up', () => {
	it('asks which team this ship works for, with the current one chosen', () => {
		open('team', setupOf([team('core', 'Core Wheelhouse'), team('test', 'Test')]));
		expect(byTestId('setup-title')?.textContent).toContain('work for?');
		expect(
			byTestId('knowledge-step-rail')?.querySelector('[aria-current="step"]')?.textContent
		).toContain('Your team');
		const radios = [...byTestId('setup-teams')!.querySelectorAll('input')] as HTMLInputElement[];
		expect(radios.map((r) => r.value)).toEqual(['core', 'test']);
		expect(radios[0].checked).toBe(true);
		const teams = [...document.querySelectorAll('a')].find((a) =>
			a.textContent?.includes('its Teams page')
		);
		expect(teams?.getAttribute('href')).toBe('https://fleetyard.io/teams');
	});

	it('shows what crews may do, and how to ask when filing is off', () => {
		open('access', setupOf([team('core', 'Core Wheelhouse')]), {
			filingOff: {
				key: 'knowledge.write',
				label: 'Crews write team knowledge',
				on: false,
				note: 'Not in the beta plan.',
				why: null,
				reason: 'plan',
				by: null
			}
		});
		const scopes = byTestId('setup-scopes')!.textContent!;
		expect(scopes).toContain('Search and read');
		expect(byTestId('setup-filing-off')?.textContent).toContain('Not in the beta plan.');
		expect(byTestId('setup-ask-filing')?.getAttribute('href')).toMatch(/^\/\?draft=/);
		expect(byTestId('setup-blocked')).not.toBeNull();
	});

	it('offers Firstmate’s projects to learn from, all ticked until chosen', () => {
		open('sources', setupOf([team('core', 'Core')]));
		const boxes = [...byTestId('setup-sources')!.querySelectorAll('input')] as HTMLInputElement[];
		expect(boxes).toHaveLength(2);
		expect(boxes.every((b) => b.checked)).toBe(true);
	});

	it('lets the projects step be skipped when Firstmate has none', () => {
		open('sources', setupOf([team('core', 'Core')]), { projects: [] });
		expect(byTestId('setup-sources')).toBeNull();
		expect(byTestId('setup-next')?.getAttribute('href')).toBe('/fleet/knowledge/setup?step=habits');
	});

	it('keeps the survey waiting while crews may not file', () => {
		open(
			'survey',
			setupOf([team('core', 'Core')], { ...emptyKnowledgePrefs(), sources: ['wheelhouse'] })
		);
		expect(byTestId('setup-survey')?.textContent).toContain('wheelhouse');
		expect((byTestId('setup-survey-start') as HTMLButtonElement).disabled).toBe(true);
	});

	it('lets the survey be asked of Firstmate once crews may file', () => {
		open(
			'survey',
			setupOf([team('core', 'Core', ['knowledge:read', 'knowledge:write'])], {
				...emptyKnowledgePrefs(),
				sources: ['wheelhouse', 'cloud']
			})
		);
		expect((byTestId('setup-survey-start') as HTMLButtonElement).disabled).toBe(false);
	});
});
