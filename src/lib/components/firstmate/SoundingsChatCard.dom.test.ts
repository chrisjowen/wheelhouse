import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { SoundingsCard } from '$lib/soundings';
import SoundingsChatCard from './SoundingsChatCard.svelte';

const card: SoundingsCard = {
	id: 'r1',
	at: '2026-12-04T11:30:00.000Z',
	headline: 'The Mac is slow: Spotlight is reindexing.',
	title: 'Spotlight reindexing',
	cause: 'A large folder was added.',
	fix: 'Let it finish, or exclude the folder.',
	more: 2
};

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

describe('SoundingsChatCard', () => {
	it('shows the headline, likely cause and suggested fix, linking to Health’s findings', () => {
		app = mount(SoundingsChatCard, { target: document.body, props: { card } });
		flushSync();
		const el = document.querySelector('[data-soundings-card]')!;
		const text = el.textContent!.replace(/\s+/g, ' ');
		expect(text).toContain('Soundings · wants a look');
		expect(text).toContain('The Mac is slow: Spotlight is reindexing.');
		expect(text).toContain('Likely cause A large folder was added.');
		expect(text).toContain('Suggested fix Let it finish, or exclude the folder.');
		expect(text).toContain('2 more items in the report');
		expect(el.querySelector('a')!.getAttribute('href')).toBe('/health?tab=findings');
	});

	it('leaves out what the report did not say', () => {
		app = mount(SoundingsChatCard, {
			target: document.body,
			props: { card: { ...card, title: null, cause: null, fix: null, more: 0 } }
		});
		flushSync();
		const el = document.querySelector('[data-soundings-card]')!;
		expect(el.querySelector('dl')).toBeNull();
		expect(el.textContent).not.toContain('more');
	});
});
