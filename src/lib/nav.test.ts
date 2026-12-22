import { describe, expect, it } from 'vitest';
import { FLEET_CHAT_SECTION, FLEET_LOCKED, harbourHref, LOGBOOK_ROW, mainSections } from './nav';

/** The Fleet plugin, on: its menu section. */
const FLEET = ['fleet/menu'];

const on = (path: string, pages: { href: string; label: string }[] = []) =>
	mainSections(path, pages)
		.filter((s) => s.on)
		.map((s) => s.label);

describe('the main sections', () => {
	// No Harbor and no Ship Decisions: the Firstmate page's task rail and chat are both now.
	const SHIP = ['Firstmate', 'Second Mates', 'Documents', 'Logbook', 'Health'];

	it('lists Your Ship, then Fleet, then the plugin pages and Plugins, each in its group', () => {
		const pages = [{ href: '/plugins/improve/proposals', label: 'Improvements' }];
		const sections = mainSections('/', pages, 0, false, FLEET);
		expect(sections.map((s) => s.label)).toEqual([
			...SHIP,
			'Fleet',
			'Alerts',
			'Activity',
			'Improvements',
			'Plugins'
		]);
		expect(sections.map((s) => s.group)).toEqual([
			...SHIP.map(() => 'ship'),
			'fleet',
			'fleet',
			'fleet',
			'plugins',
			'plugins'
		]);
		expect(sections.find((s) => s.label === 'Improvements')!.key).toBeNull();
		expect(sections.at(-1)!.href).toBe('/plugins');
	});

	it('lists Crew after Firstmate only while a crew discussion is open, or on its page', () => {
		expect(mainSections('/').map((s) => s.key)).not.toContain('crew');
		expect(
			mainSections('/', [], 2)
				.map((s) => s.label)
				.slice(0, 3)
		).toEqual(['Firstmate', 'Crew', 'Second Mates']);
		expect(on('/crew')).toEqual(['Crew']);
	});

	it('marks the section the page belongs to', () => {
		expect(on('/')).toEqual(['Firstmate']);
		expect(on('/tasks/t1/doc')).toEqual(['Firstmate']);
		expect(on('/second-mates')).toEqual(['Second Mates']);
		expect(on('/second-mates/docket')).toEqual(['Second Mates']);
		expect(on('/documents')).toEqual(['Documents']);
		expect(on('/records/wheelhouse/wh-x')).toEqual(['Documents']);
		expect(on('/library/wheelhouse/guides/x')).toEqual(['Documents']);
		expect(on('/projects/lumen')).toEqual(['Firstmate']);
		expect(on('/projects/lumen/passage/edit')).toEqual(['Firstmate']);
		expect(on('/events')).toEqual([]);
		expect(on('/settings/events')).toEqual([]);
		expect(on('/remotes')).toEqual([]);
		expect(on('/settings/remote')).toEqual([]);
		expect(on('/plugins')).toEqual(['Plugins']);
		expect(on('/health')).toEqual(['Health']);
		for (const p of ['/headroom', '/time', '/decisions']) expect(on(p)).toEqual(['Logbook']);
		// Settings sits at the menu's foot, not among the sections.
		expect(on('/settings/plugins/github-issues')).toEqual([]);
	});

	it('marks Fleet for every Fleet page, and Activity as Soon', () => {
		const here = (p: string) =>
			mainSections(p, [], 0, false, FLEET)
				.filter((s) => s.on)
				.map((s) => s.label);
		expect(here('/fleet')).toEqual(['Fleet']);
		expect(here('/fleet/new')).toEqual(['Fleet']);
		expect(here('/fleetwood')).toEqual([]);
		expect(here('/fleet/alerts')).toEqual(['Alerts']);
		const activity = mainSections('/', [], 0, false, FLEET).find((s) => s.key === 'activity')!;
		expect(activity).toMatchObject({ soon: true, on: false });
		expect(FLEET_LOCKED).toContain('Connect this Mac in Fleet');
	});

	it('lists Chat and People after Fleet only while Crew chat is on, and only with Fleet', () => {
		const fleet = (p: string, sections: string[]) =>
			mainSections(p, [], 0, false, sections)
				.filter((s) => s.group === 'fleet')
				.map((s) => `${s.label}${s.on ? ' (on)' : ''}`);
		expect(fleet('/fleet/chat', [...FLEET, FLEET_CHAT_SECTION])).toEqual([
			'Fleet',
			'Chat (on)',
			'People',
			'Alerts',
			'Activity'
		]);
		expect(fleet('/fleet/people', [...FLEET, FLEET_CHAT_SECTION])).toEqual([
			'Fleet',
			'Chat',
			'People (on)',
			'Alerts',
			'Activity'
		]);
		expect(fleet('/fleet', [...FLEET, FLEET_CHAT_SECTION])).toEqual([
			'Fleet (on)',
			'Chat',
			'People',
			'Alerts',
			'Activity'
		]);
		expect(fleet('/fleet', FLEET)).toEqual(['Fleet (on)', 'Alerts', 'Activity']);
		expect(fleet('/', [FLEET_CHAT_SECTION])).toEqual([]);
	});

	it('has no Fleet group at all while the Fleet plugin is off', () => {
		expect(mainSections('/fleet', [], 0, true).map((s) => s.label)).toEqual([...SHIP, 'Plugins']);
		expect(mainSections('/', [], 0, true, ['nobody/menu']).map((s) => s.group)).not.toContain(
			'fleet'
		);
	});

	it('opens Settings → Plugins from the Logbook’s row too', () => {
		expect(LOGBOOK_ROW.map((p) => p.label)).toEqual([
			'Headroom',
			'Where time went',
			'Decided for you',
			'Plugins'
		]);
		expect(LOGBOOK_ROW.at(-1)!.href).toBe('/settings/plugins');
	});

	it('marks a plugin page, not the Logbook or the Plugins marketplace', () => {
		const pages = [{ href: '/plugins/improve/proposals', label: 'Improvements' }];
		expect(on('/plugins/improve/proposals', pages)).toEqual(['Improvements']);
		expect(on('/plugins/improve/proposals')).toEqual([]);
	});
});

describe('the way back from a task', () => {
	it('opens the task’s project page, else the home page’s task rail', () => {
		expect(harbourHref('lumen')).toBe('/projects/lumen');
		expect(harbourHref('ai innovations/chat')).toBe('/projects/ai%20innovations%2Fchat');
		expect(harbourHref()).toBe('/');
		expect(harbourHref(null)).toBe('/');
	});
});
