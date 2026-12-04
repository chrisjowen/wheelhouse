import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shipsOf } from '$lib/sea';
import { question, taskSummary } from '../../../../tests/helpers/task-summary';

const { default: Sea } = await import('./Sea.svelte');

let app: ReturnType<typeof mount> | null = null;
beforeEach(() => {
	vi.stubGlobal(
		'matchMedia',
		vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
	);
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const fleet = shipsOf([
	question('onboarding'),
	taskSummary('stuck', 'blocked', { shortTitle: 'Nightly sync' }),
	taskSummary('busy', 'working', { busy: true, shortTitle: 'Faster search' }),
	taskSummary('next', 'queued', { shortTitle: 'Comments' }),
	taskSummary('home', 'landed', { shortTitle: 'Landed already' })
]);

describe('the sea', () => {
	it('puts Firstmate’s flagship and every ship at sea on it, each named with its state', () => {
		app = mount(Sea, { target: document.body, props: { ships: fleet, onPick: () => {} } });
		flushSync();
		const ships = [...document.querySelectorAll<HTMLElement>('[data-ship]')];
		expect(ships.map((s) => s.dataset.ship)).toEqual([
			'firstmate',
			'onboarding',
			'stuck',
			'busy',
			'next'
		]);
		expect(ships.map((s) => s.dataset.berth ?? null)).toEqual([
			null,
			'call',
			'trouble',
			'under-way',
			'queued'
		]);
		expect(document.querySelector('[data-ship="busy"]')?.getAttribute('aria-label')).toBe(
			'Faster search: Working'
		);
	});

	it('lists what wants the captain under the heading, and picks a ship or the flagship', () => {
		const onPick = vi.fn();
		app = mount(Sea, {
			target: document.body,
			props: { ships: fleet, onPick, selected: 'onboarding' }
		});
		flushSync();
		expect(document.querySelector('.sub')?.textContent).toContain('2 ships have come in for you.');
		const calls = [...document.querySelectorAll<HTMLButtonElement>('button.call')];
		expect(calls.map((c) => c.textContent?.trim())).toEqual([
			'Your callonboarding',
			'StuckNightly sync'
		]);
		expect(calls[0].getAttribute('aria-pressed')).toBe('true');

		calls[1].click();
		document.querySelector<HTMLButtonElement>('[data-ship="busy"]')!.click();
		document.querySelector<HTMLButtonElement>('[data-ship="firstmate"]')!.click();
		expect(onPick.mock.calls.map(([id]) => id)).toEqual(['stuck', 'busy', 'firstmate']);
	});
});
