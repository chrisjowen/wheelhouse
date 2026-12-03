import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { SoundingsCard } from '$lib/soundings';
import type { BridgeMessage } from '$lib/types';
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
		app = mount(SoundingsChatCard, {
			target: document.body,
			props: { card, now: Date.parse(card.at) }
		});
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
			props: { card: { ...card, title: null, cause: null, fix: null, more: 0 }, now: 0 }
		});
		flushSync();
		const el = document.querySelector('[data-soundings-card]')!;
		expect(el.querySelector('dl')).toBeNull();
		expect(el.textContent).not.toContain('more');
	});

	it('offers to ask Firstmate, then follows the ask and says when no answer has come', () => {
		app = mount(SoundingsChatCard, { target: document.body, props: { card, now: 0 } });
		flushSync();
		expect(document.querySelector('[data-soundings-ask] button')!.textContent).toContain(
			'Ask Firstmate to look into it'
		);
		unmount(app);
		const sent: BridgeMessage = {
			requestId: 'wh-soundings-report-r1',
			text: 'Please look.',
			taskId: null,
			submittedAt: '2026-12-04T11:31:00.000Z',
			delivery: 'delivered',
			deliveryDetail: null,
			acknowledged: null,
			noteId: 'n1',
			reply: null
		};
		app = mount(SoundingsChatCard, {
			target: document.body,
			props: { card, message: sent, now: Date.parse('2026-12-04T11:51:00.000Z') }
		});
		flushSync();
		const ask = document.querySelector('[data-soundings-ask]')!;
		expect(ask.querySelector('button')).toBeNull();
		expect(ask.querySelector('[data-ask-state]')!.getAttribute('data-ask-state')).toBe('unheard');
		expect(ask.textContent).toContain(
			'No response yet: Firstmate has not picked it up in 20 minutes'
		);
	});
});
