import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { question, taskSummary } from '../../../../tests/helpers/task-summary';

vi.mock('$app/state', () => ({
	page: { data: { sessionToken: 'tok' }, url: new URL('http://wh.test/') }
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: vi.fn() }));

const { default: RailColumn, COLUMN_KEY, savedColumn } = await import('./RailColumn.svelte');

const tasks = [question('onboarding'), taskSummary('busy', 'working', { busy: true })];
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	localStorage.clear();
	vi.stubGlobal('matchMedia', () => ({
		matches: true,
		addEventListener: () => {},
		removeEventListener: () => {}
	}));
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const open = (atSea: boolean, onPickShip = vi.fn()) => {
	app = mount(RailColumn, {
		target: document.body,
		props: { atSea, onPickShip, tasks, projects: [], secondMates: [], now: Date.now() }
	});
	flushSync();
	return onPickShip;
};
const toggle = (which: 'deck' | 'sea') =>
	document.querySelector<HTMLButtonElement>(`[data-column="${which}"]`);
const rail = () => document.querySelector('aside[aria-label="Tasks and decisions"]');
const sea = () => document.querySelector('[data-sea]');

describe('the rail’s column, On deck or At sea', () => {
	it('is On deck as it always was while At sea is off: no toggle, no ships', () => {
		open(false);
		expect(toggle('sea')).toBeNull();
		expect(rail()).not.toBeNull();
		expect(sea()).toBeNull();
	});

	it('toggles to the fleet at sea and back, counting the ships that want the captain', () => {
		open(true);
		expect(rail()).not.toBeNull();
		expect(toggle('sea')!.textContent).toContain('At sea');
		expect(toggle('sea')!.querySelector('.column-count')?.textContent).toBe('1');

		toggle('sea')!.click();
		flushSync();
		expect(sea()).not.toBeNull();
		expect(rail()).toBeNull();
		expect(toggle('sea')!.getAttribute('aria-pressed')).toBe('true');
		expect(savedColumn()).toBe('sea');
		expect(localStorage.getItem(COLUMN_KEY)).toBe('sea');

		toggle('deck')!.click();
		flushSync();
		expect(rail()).not.toBeNull();
		expect(savedColumn()).toBe('deck');
	});

	it('hands a ship picked at sea to the page, which opens its stream', () => {
		const onPickShip = open(true);
		toggle('sea')!.click();
		flushSync();
		document.querySelector<HTMLButtonElement>('[data-ship="onboarding"]')!.click();
		document.querySelector<HTMLButtonElement>('[data-ship="firstmate"]')!.click();
		expect(onPickShip.mock.calls.map(([id]) => id)).toEqual(['onboarding', 'firstmate']);
	});
});
