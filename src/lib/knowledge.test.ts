import { describe, expect, it } from 'vitest';
import {
	emptyKnowledgePrefs,
	knowledgeRule,
	setupSteps,
	summariseUsage,
	surveyDraft,
	worksForTeam,
	type KnowledgePrefs,
	type KnowledgeTeamView,
	type KnowledgeView
} from './knowledge';

/** Team knowledge's guided setup, usage and what agents are told: pure, shared by pages and server. */

const team = (slug: string, name: string, scopes = ['knowledge:read']): KnowledgeTeamView => ({
	slug,
	name,
	role: 'owner',
	scopes,
	server: `docket-${slug}`,
	refreshAt: '2026-12-05T10:30:00Z',
	expiresAt: '2026-12-05T11:00:00Z',
	expired: false
});
const view = (
	teams: KnowledgeTeamView[],
	state: KnowledgeView['state'] = 'connected'
): KnowledgeView => ({
	state,
	gateway: 'https://fleetyard.io',
	online: true,
	teams,
	withdrawn: [],
	receivedAt: '2026-12-05T10:00:00Z',
	registration: null
});
const prefs = (over: Partial<KnowledgePrefs> = {}): KnowledgePrefs => ({
	...emptyKnowledgePrefs(),
	...over
});
const READ_WRITE = ['knowledge:read', 'knowledge:write'];

describe('worksForTeam', () => {
	it('is the chosen team while this ship still reaches it, else the first', () => {
		const v = view([team('core', 'Core'), team('test', 'Test')]);
		expect(worksForTeam(v, { worksFor: 'test' })?.slug).toBe('test');
		expect(worksForTeam(v, { worksFor: 'gone' })?.slug).toBe('core');
		expect(worksForTeam(view([]), { worksFor: null })).toBeNull();
	});
});

describe('setupSteps', () => {
	it('walks a read-only team with nothing set up: choose a team, filing blocked, the rest to do', () => {
		const steps = setupSteps(view([team('core', 'Core'), team('test', 'Test')]), prefs());
		expect(steps.map((s) => [s.step, s.state])).toEqual([
			['team', 'todo'],
			['access', 'blocked'],
			['sources', 'todo'],
			['habits', 'todo'],
			['survey', 'blocked']
		]);
	});

	it('counts the only team as chosen, and finishes once a crew has filed', () => {
		const steps = setupSteps(
			view([team('core', 'Core', READ_WRITE)]),
			prefs({ sources: ['wheelhouse'], habitsAt: '2026-12-05T10:00:00Z' }),
			{ filed: 3 }
		);
		expect(steps.every((s) => s.state === 'done')).toBe(true);
	});

	it('blocks the team step with the reason when this ship reaches no team', () => {
		const [first] = setupSteps(view([], 'waiting'), prefs());
		expect(first).toMatchObject({ step: 'team', state: 'blocked' });
		expect(first.detail).toContain('remote access');
	});

	it('leaves the survey to do once asked, until crews file', () => {
		const steps = setupSteps(
			view([team('core', 'Core', READ_WRITE)]),
			prefs({ surveyedAt: '2026-12-05T10:00:00Z' })
		);
		expect(steps.at(-1)).toMatchObject({ step: 'survey', state: 'todo' });
		expect(steps.at(-1)?.detail).toContain('Asked of Firstmate');
	});
});

describe('knowledgeRule', () => {
	it('names the works-for team and the others, filing only where the team allows it', () => {
		const v = view([team('core', 'Core'), team('test', 'Test', READ_WRITE)]);
		expect(knowledgeRule(v, prefs({ worksFor: 'core' }))).toEqual({
			team: 'Core',
			server: 'docket-core',
			others: ['docket-test'],
			search: true,
			file: false,
			report: true
		});
		expect(knowledgeRule(v, prefs({ worksFor: 'test' }))?.file).toBe(true);
	});

	it('says nothing when no team is reached or every habit is off', () => {
		expect(knowledgeRule(view([], 'waiting'), prefs())).toBeNull();
		expect(
			knowledgeRule(
				view([team('core', 'Core')]),
				prefs({ habits: { search: false, file: false, report: false } })
			)
		).toBeNull();
	});
});

describe('summariseUsage', () => {
	it('counts searches, answers, reads and filings since the window opened, by team', () => {
		const u = summariseUsage(
			[
				{ at: '2026-12-01T00:00:00Z', team: 'a', kind: 'search', outcome: 'hit' },
				{ at: '2026-12-02T00:00:00Z', team: 'a', kind: 'search', outcome: 'miss' },
				{ at: '2026-12-02T00:00:00Z', team: 'b', kind: 'read', outcome: 'ok' },
				{ at: '2026-12-03T00:00:00Z', team: 'b', kind: 'file', outcome: 'filed' },
				{ at: '2026-12-03T00:00:00Z', team: 'b', kind: 'file', outcome: 'error' },
				{ at: '2026-11-01T00:00:00Z', team: 'a', kind: 'search', outcome: 'hit' }
			],
			new Date('2026-11-28T00:00:00Z')
		);
		expect(u).toMatchObject({
			searches: 2,
			answered: 1,
			reads: 1,
			filed: 1,
			failed: 1,
			lastAt: '2026-12-03T00:00:00Z'
		});
		expect(u.teams).toEqual({
			a: { searches: 2, answered: 1, reads: 0, filed: 0 },
			b: { searches: 0, answered: 0, reads: 1, filed: 1 }
		});
	});
});

describe('surveyDraft', () => {
	it('asks Firstmate for one crew a project, filing with evidence into the team’s server', () => {
		const d = surveyDraft({ name: 'Core', server: 'docket-core' }, [
			{ id: 'wheelhouse', name: 'wheelhouse' },
			{ id: 'cloud', name: 'Fleetyard' }
		]);
		expect(d).toContain('wheelhouse, Fleetyard (cloud)');
		expect(d).toContain('`docket-core`');
		expect(d).toContain('docket_remember');
		expect(d).toContain('never values');
	});
});
