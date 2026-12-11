import { describe, expect, it, vi } from 'vitest';
import { FLEET_LOCKED, harbourHref, LOGBOOK_ROW, mainSections } from './nav';

/** The Fleet plugin, on: its menu section. */
// Fleet's pages beyond its first version, kept dormant (lib/fleet.ts FLEET_FIRST_VERSION).
vi.mock('$lib/fleet', async (actual) => ({
	...(await actual<typeof import('$lib/fleet')>()),
	FLEET_FIRST_VERSION: false
}));

const FLEET = ['fleet/menu'];

const on = (path: string, pages: { href: string; label: string }[] = []) =>
	mainSections(path, pages)
		.filter((s) => s.on)
		.map((s) => s.label);

describe('the main sections', () => {
	it('lists the built-in sections in order, then the plugin pages', () => {
		const pages = [{ href: '/plugins/improve/proposals', label: 'Improvements' }];
		expect(mainSections('/', pages, 0, false, FLEET).map((s) => s.label)).toEqual([
			'Firstmate',
			'Harbour',
			'Decisions',
			'Documents',
			'Fleet',
			'Health',
			'Logbook',
			'Plugins',
			'Improvements'
		]);
		expect(mainSections('/', pages).at(-1)!.key).toBeNull();
	});

	it('lists Crew after Firstmate only while a crew discussion is open, or on its page', () => {
		expect(mainSections('/').map((s) => s.key)).not.toContain('crew');
		expect(
			mainSections('/', [], 2)
				.map((s) => s.label)
				.slice(0, 3)
		).toEqual(['Firstmate', 'Crew', 'Harbour']);
		expect(on('/crew')).toEqual(['Crew']);
	});

	it('marks the section the page belongs to', () => {
		expect(on('/')).toEqual(['Firstmate']);
		expect(on('/harbour')).toEqual(['Harbour']);
		expect(on('/tasks/t1/doc')).toEqual(['Harbour']);
		expect(on('/documents')).toEqual(['Documents']);
		expect(on('/records/wheelhouse/wh-x')).toEqual(['Documents']);
		expect(on('/library/wheelhouse/guides/x')).toEqual(['Documents']);
		expect(on('/projects/lumen')).toEqual(['Harbour']);
		expect(on('/projects/lumen/passage/edit')).toEqual(['Harbour']);
		expect(on('/inbox')).toEqual(['Decisions']);
		expect(on('/events')).toEqual([]);
		expect(on('/settings/events')).toEqual([]);
		expect(on('/remotes')).toEqual([]);
		expect(on('/settings/remote')).toEqual([]);
		expect(on('/plugins')).toEqual(['Plugins']);
		expect(on('/health')).toEqual(['Health']);
		for (const p of ['/headroom', '/time', '/decisions']) expect(on(p)).toEqual(['Logbook']);
		// Settings, Plugins among them, sits behind the header's gear, not in the menu.
		expect(on('/settings/plugins/github-issues')).toEqual([]);
	});

	it('puts Fleet after Documents while the Fleet plugin is on', () => {
		expect(mainSections('/', [], 0, false, FLEET).map((s) => s.label)).toEqual([
			'Firstmate',
			'Harbour',
			'Decisions',
			'Documents',
			'Fleet',
			'Health',
			'Logbook',
			'Plugins'
		]);
		const here = (p: string) =>
			mainSections(p, [], 0, false, FLEET)
				.filter((s) => s.on)
				.map((s) => s.label);
		expect(here('/fleet')).toEqual(['Fleet']);
		expect(here('/fleet/events')).toEqual(['Fleet']);
		expect(here('/fleetwood')).toEqual([]);
	});

	it('has no Fleet at all while the Fleet plugin is off', () => {
		expect(mainSections('/fleet', [], 0, true).map((s) => s.label)).toEqual([
			'Firstmate',
			'Harbour',
			'Decisions',
			'Documents',
			'Health',
			'Logbook',
			'Plugins'
		]);
		expect(mainSections('/', [], 0, true, ['nobody/menu']).map((s) => s.key)).not.toContain(
			'fleet'
		);
	});

	it('lists Fleet’s own pages under it, Comms first, each its own page, locked but the Overview and Remotes until it has joined', () => {
		const pages = (p: string, joined: boolean) =>
			mainSections(p, [], 0, joined, FLEET).find((s) => s.key === 'fleet')!.children!;
		expect(pages('/fleet/people', true)).toEqual([
			{ href: '/fleet/comms', label: 'Comms', on: false, locked: null, soon: false },
			{ href: '/fleet', label: 'Overview', on: false, locked: null, soon: false },
			{ href: '/fleet/remotes', label: 'Remotes', on: false, locked: null, soon: false },
			{ href: '/fleet/people', label: 'People', on: true, locked: null, soon: false },
			{
				href: '/fleet/machines',
				label: 'Firstmates & machines',
				on: false,
				locked: null,
				soon: false
			},
			{ href: '/fleet/knowledge', label: 'Knowledge', on: false, locked: null, soon: false },
			// Coming soon: listed, and its page says so.
			{ href: '/fleet/events', label: 'Events', on: false, locked: null, soon: false }
		]);
		const unjoined = pages('/fleet', false);
		expect(unjoined.map((p) => p.locked)).toEqual([
			FLEET_LOCKED,
			null,
			null,
			FLEET_LOCKED,
			FLEET_LOCKED,
			FLEET_LOCKED,
			FLEET_LOCKED
		]);
		expect(FLEET_LOCKED).toContain('Fleet → Overview');
		// No other section has pages under it.
		expect(mainSections('/', [], 0, false, FLEET).filter((s) => s.children)).toHaveLength(1);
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

describe('the way back to Harbour', () => {
	it('opens the Harbour board for the task’s project, never the home page', () => {
		expect(harbourHref('lumen')).toBe('/harbour?project=lumen');
		expect(harbourHref('ai innovations/chat')).toBe('/harbour?project=ai%20innovations%2Fchat');
		expect(harbourHref()).toBe('/harbour');
		expect(harbourHref(null)).toBe('/harbour');
	});
});
