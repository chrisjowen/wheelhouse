import { describe, expect, it } from 'vitest';
import { FLEET_LOCKED, harbourHref, LOGBOOK_ROW, mainSections } from './nav';

const on = (path: string, pages: { href: string; label: string }[] = []) =>
	mainSections(path, pages)
		.filter((s) => s.on)
		.map((s) => s.label);

describe('the main sections', () => {
	it('lists the built-in sections in order, then the plugin pages', () => {
		const pages = [{ href: '/plugins/improve/proposals', label: 'Improvements' }];
		expect(mainSections('/', pages).map((s) => s.label)).toEqual([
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

	it('lists At sea after Firstmate only while it is on', () => {
		expect(mainSections('/sea', [], 0, false).map((s) => s.key)).not.toContain('sea');
		const sections = mainSections('/sea', [], 0, false, true);
		expect(sections.map((s) => s.label).slice(0, 3)).toEqual(['Firstmate', 'At sea', 'Harbour']);
		expect(sections.find((s) => s.key === 'sea')).toMatchObject({ href: '/sea', on: true });
		expect(mainSections('/', [], 0, false, true).find((s) => s.key === 'sea')!.on).toBe(false);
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
		expect(on('/plugins')).toEqual(['Plugins']);
		expect(on('/health')).toEqual(['Health']);
		for (const p of ['/headroom', '/time', '/decisions']) expect(on(p)).toEqual(['Logbook']);
		// Settings, Plugins among them, sits behind the header's gear, not in the menu.
		expect(on('/settings/plugins/github-issues')).toEqual([]);
	});

	it('puts Fleet after Documents, always', () => {
		expect(mainSections('/', [], 0).map((s) => s.label)).toEqual([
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
			mainSections(p, [], 0)
				.filter((s) => s.on)
				.map((s) => s.label);
		expect(here('/fleet')).toEqual(['Fleet']);
		expect(here('/fleet/remotes')).toEqual(['Fleet']);
		expect(here('/fleet/events')).toEqual(['Fleet']);
		expect(here('/fleetwood')).toEqual([]);
	});

	it('lists Fleet’s own pages under it, each its own page, locked but the Overview until it has joined', () => {
		const pages = (p: string, joined: boolean) =>
			mainSections(p, [], 0, joined).find((s) => s.key === 'fleet')!.children!;
		expect(pages('/fleet/mates', true)).toEqual([
			{ href: '/fleet', label: 'Overview', on: false, locked: null, soon: false },
			{ href: '/fleet/remotes', label: 'Remotes', on: false, locked: null, soon: false },
			{ href: '/fleet/mates', label: 'Second mates', on: true, locked: null, soon: false },
			{ href: '/fleet/knowledge', label: 'Knowledge', on: false, locked: null, soon: false },
			// Coming soon: listed, and its page says so.
			{ href: '/fleet/events', label: 'Events', on: false, locked: null, soon: true }
		]);
		const unjoined = pages('/fleet', false);
		expect(unjoined[0].locked).toBeNull();
		expect(unjoined.slice(1).map((p) => p.locked)).toEqual([
			FLEET_LOCKED,
			FLEET_LOCKED,
			FLEET_LOCKED,
			FLEET_LOCKED
		]);
		expect(FLEET_LOCKED).toContain('Fleet → Overview');
		// No other section has pages under it.
		expect(mainSections('/', [], 0).filter((s) => s.children)).toHaveLength(1);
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
