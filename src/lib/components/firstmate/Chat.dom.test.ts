import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from '$app/state';
import { firstmateChat } from '$lib/client/chat.svelte';
import { liveCall } from '$lib/client/livecall.svelte';
import { briefKey, readBrief } from '$lib/live/briefing';
import { reactions } from '$lib/client/reactions.svelte';
import { WINDOW_ITEMS, WINDOW_STEP } from '$lib/chat/window';

vi.mock('$app/state', () => ({ page: { data: {} } }));

const { default: Chat } = await import('./Chat.svelte');

const record = (uuid: string, at: string, rest: Record<string, unknown>) => ({
	uuid,
	timestamp: `2026-10-30T16:${at}:00.000Z`,
	sessionId: 's',
	...rest
});
const captain = (uuid: string, at: string, content: string) =>
	record(uuid, at, { type: 'user', message: { role: 'user', content } });
const firstmate = (uuid: string, at: string, text: string) =>
	record(uuid, at, {
		type: 'assistant',
		message: { id: uuid, role: 'assistant', content: [{ type: 'text', text }] }
	});

const REPLY =
	'> Replying to Firstmate: “The scout found it: the 40% growth is the URL polyfill.”\n\nGood find. Does it break anyone?';

let app: ReturnType<typeof mount>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
	vi.stubGlobal('fetch', fetchMock);
	Element.prototype.scrollIntoView = vi.fn();
	firstmateChat.session = {
		schema: 'wheelhouse-firstmate-session.v1',
		state: 'ours',
		reason: null,
		canSend: true,
		attach: null,
		skipPermissions: false,
		picker: null,
		menu: null,
		busy: false
	};
	firstmateChat.records = [
		captain('u1', '10', 'Why did the bundle grow?'),
		firstmate('a1', '11', 'The scout found it: the **40% growth is the URL polyfill**.'),
		record('d1', '11', { type: 'system', subtype: 'turn_duration', durationMs: 1000 }),
		captain('u2', '20', REPLY)
	];
	open();
});

/** Mounts the chat afresh, as a reload of the page does. */
const open = () => {
	document.body.innerHTML = '';
	app = mount(Chat, {
		target: document.body,
		props: {
			token: 't',
			railOpen: false,
			onToggleRail: () => {},
			health: { label: 'All quiet', tone: 'success' },
			now: Date.parse('2026-10-30T16:30:00Z')
		}
	});
	flushSync();
};

afterEach(() => {
	unmount(app);
	for (const p of firstmateChat.pending) firstmateChat.dismiss(p.id);
	firstmateChat.records = [];
	firstmateChat.session = null;
	delete (page.data as Record<string, unknown>).messages;
	vi.unstubAllGlobals();
});

const bubbles = () => [...document.querySelectorAll<HTMLElement>('[data-bubble]')];
const bubble = (id: string) => document.querySelector<HTMLElement>(`[data-bubble="${id}"]`);

it.each(['codex', 'opencode', 'pi', 'grok'] as const)(
	'keeps %s in the existing chat with its composer and optional terminal drawer',
	(harness) => {
		firstmateChat.session = { ...firstmateChat.session!, harness };
		flushSync();
		expect(document.querySelector('[data-native-harness]')).toBeNull();
		expect(bubbles()[0].closest('[hidden]')).toBeNull();
		const composer = document.querySelector('[role="textbox"]');
		expect(composer).not.toBeNull();
		expect(composer?.closest('[hidden]')).toBeNull();
		expect(composer?.getAttribute('contenteditable')).toBe('true');
		expect(document.querySelector('[aria-label="Show Firstmate’s terminal"]')).not.toBeNull();
	}
);

it('shows a visible recovery panel and opens the drawer for a legacy session', () => {
	firstmateChat.session = {
		...firstmateChat.session!,
		harness: 'codex',
		canSend: false,
		reason: 'This session predates chat integration.'
	};
	flushSync();
	const panel = document.querySelector('[data-session-recovery]');
	expect(panel?.textContent).toContain('Restart needed to connect chat');
	expect(panel?.textContent).toContain('Closing Wheelhouse alone leaves it running');
	const button = panel?.querySelector('button');
	expect(button).not.toBeNull();
	button?.click();
	flushSync();
	expect(document.querySelector('[data-firstmate-terminal]')).not.toBeNull();
});

const touch = (target: Element, type: string, x: number) => {
	const e = new Event(type, { bubbles: true });
	const touches = type === 'touchend' ? [] : [{ clientX: x, clientY: 100 }];
	Object.defineProperty(e, 'touches', { value: touches });
	target.dispatchEvent(e);
};
const swipe = (target: Element) => {
	touch(target, 'touchstart', 10);
	touch(target, 'touchmove', 40);
	touch(target, 'touchmove', 80);
	expect(target.closest<HTMLElement>('[data-bubble]')!.style.transform).toBe(
		firstmateChat.session?.canSend ? 'translateX(70px)' : ''
	);
	touch(target, 'touchend', 80);
	flushSync();
};
const draft = () => document.querySelector('[aria-label="Replying to a message"]');

describe('replies in the chat', () => {
	it('shows a sent reply as its quote and the captain’s words, not raw quote text', () => {
		const reply = bubbles().find((b) => b.dataset.bubble === 'u2')!;
		const quote = reply.querySelector<HTMLButtonElement>('.reply-quote')!;
		expect(quote.textContent).toMatch(/Firstmate/);
		expect(quote.textContent).toMatch(/40% growth is the URL polyfill/);
		expect(reply.textContent).toMatch(/Good find\. Does it break anyone\?$/);
		expect(reply.textContent).not.toMatch(/Replying to/);
	});

	it('takes the captain back to the quoted message and lights it up', async () => {
		const reply = bubbles().find((b) => b.dataset.bubble === 'u2')!;
		const quote = reply.querySelector<HTMLButtonElement>('.reply-quote')!;
		expect(quote.disabled).toBe(false);
		quote.click();
		const original = bubbles().find((b) => b.textContent?.trim().startsWith('The scout'))!;
		expect(original.scrollIntoView).toHaveBeenCalled();
		await vi.waitFor(() => expect(original.classList.contains('reply-flash')).toBe(true));
	});

	it('starts a reply from a message’s Reply button and sends it with the quote', async () => {
		const button = document.querySelector<HTMLButtonElement>(
			'button[aria-label="Reply to this message from Firstmate"]'
		)!;
		button.click();
		flushSync();
		const draft = document.querySelector('[aria-label="Replying to a message"]');
		expect(draft?.textContent).toMatch(/The scout found it: the 40% growth is the URL polyfill\./);

		const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
		editor.textContent = 'Queue it for 3.0.';
		editor.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		editor.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
		);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/firstmate/input')!;
		expect(JSON.parse((init as RequestInit).body as string).text).toBe(
			'> Replying to Firstmate: “The scout found it: the 40% growth is the URL polyfill.”\n\nQueue it for 3.0.'
		);
		flushSync();
		expect(document.querySelector('[aria-label="Replying to a message"]')).toBeNull();
	});

	describe('thumbs-up', () => {
		const thumbs = () =>
			document.querySelector<HTMLButtonElement>('button.thumbs-btn[aria-pressed]')!;
		const sent = () =>
			fetchMock.mock.calls
				.filter(([url]) => url === '/api/firstmate/input')
				.map(([, init]) => JSON.parse((init as RequestInit).body as string).text);
		/** The server's marks, as another device would read them. */
		let server: string[];
		let refuse: boolean;
		/** A fresh page load: the marks come from the server, not from this page. */
		const reload = async () => {
			unmount(app);
			reactions.reset();
			open();
			await vi.waitFor(() =>
				expect(
					fetchMock.mock.calls.filter(([u]) => u === '/api/firstmate/reactions').length
				).toBeGreaterThan(0)
			);
			await Promise.resolve();
			flushSync();
		};
		beforeEach(async () => {
			server = [];
			refuse = false;
			fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
				if (url !== '/api/firstmate/reactions') return new Response('{}', { status: 200 });
				let changed = false;
				if (init?.method === 'POST') {
					if (refuse) return new Response('{"message":"no"}', { status: 503 });
					const { id, on } = JSON.parse(init.body as string);
					changed = server.includes(id) !== on;
					server = on ? [...server.filter((x) => x !== id), id] : server.filter((x) => x !== id);
				}
				return new Response(JSON.stringify({ liked: server, changed }), { status: 200 });
			});
			fetchMock.mockClear();
			await reload();
			fetchMock.mockClear();
		});
		afterEach(() => reactions.reset());

		it('marks the message, tells Firstmate which, and the server keeps the mark', async () => {
			expect(thumbs().getAttribute('aria-pressed')).toBe('false');
			thumbs().click();
			flushSync();
			expect(thumbs().getAttribute('aria-pressed')).toBe('true');
			expect(document.querySelector('.thumbs-mark')?.textContent).toBe('👍');
			await vi.waitFor(() =>
				expect(sent()).toEqual(['👍 on: “The scout found it: the 40% growth is the URL polyfill.”'])
			);
			await vi.waitFor(() => expect(server).toHaveLength(1));

			fetchMock.mockClear();
			await reload();
			await vi.waitFor(() => expect(thumbs().getAttribute('aria-pressed')).toBe('true'));
			expect(document.querySelector('.thumbs-mark')).not.toBeNull();
		});

		it('takes the mark back on a second click without sending anything', async () => {
			thumbs().click();
			flushSync();
			await vi.waitFor(() => expect(sent()).toHaveLength(1));
			await vi.waitFor(() => expect(server).toHaveLength(1));
			thumbs().click();
			flushSync();
			expect(thumbs().getAttribute('aria-pressed')).toBe('false');
			expect(document.querySelector('.thumbs-mark')).toBeNull();
			await vi.waitFor(() => expect(server).toEqual([]));
			expect(sent()).toHaveLength(1);
			await reload();
			expect(thumbs().getAttribute('aria-pressed')).toBe('false');
		});

		it('undoes the mark when the server refuses to keep it', async () => {
			refuse = true;
			thumbs().click();
			flushSync();
			expect(thumbs().getAttribute('aria-pressed')).toBe('true');
			await vi.waitFor(() => expect(thumbs().getAttribute('aria-pressed')).toBe('false'));
			expect(server).toEqual([]);
			expect(sent()).toEqual([]);
		});

		it('sends no second note for a message already marked on another device', async () => {
			server = ['a1-t'];
			expect(thumbs().getAttribute('aria-pressed')).toBe('false');
			thumbs().click();
			await vi.waitFor(() =>
				expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit)?.method === 'POST')).toBe(
					true
				)
			);
			await new Promise((r) => setTimeout(r, 0));
			flushSync();
			expect(thumbs().getAttribute('aria-pressed')).toBe('true');
			expect(server).toEqual(['a1-t']);
			expect(sent()).toEqual([]);
		});

		it('shows a mark given on another device once the page regains focus', async () => {
			server = ['a1-t'];
			window.dispatchEvent(new Event('focus'));
			await vi.waitFor(() => {
				flushSync();
				expect(thumbs().getAttribute('aria-pressed')).toBe('true');
			});
		});
	});

	it('offers no reply while Firstmate cannot be messaged', () => {
		firstmateChat.session = { ...firstmateChat.session!, state: 'none', canSend: false };
		flushSync();
		expect(document.querySelector('.reply-btn')).toBeNull();
		expect(document.querySelector('.thumbs-btn')).toBeNull();
	});

	describe('swiping a bubble', () => {
		const scout = () => bubbles().find((b) => b.textContent?.trim().startsWith('The scout'))!;

		it('starts a reply when a Firstmate bubble is swiped right', () => {
			swipe(scout());
			expect(draft()?.textContent).toMatch(/40% growth is the URL polyfill/);
		});

		it('leaves a sideways scroll inside a wide code block alone', () => {
			const pre = document.createElement('pre');
			pre.style.overflowX = 'auto';
			pre.innerHTML = '<code>wide</code>';
			Object.defineProperty(pre, 'scrollWidth', { value: 900 });
			Object.defineProperty(pre, 'clientWidth', { value: 300 });
			scout().append(pre);
			const code = pre.firstElementChild!;
			touch(code, 'touchstart', 10);
			touch(code, 'touchmove', 80);
			expect(scout().style.transform).toBe('');
			touch(code, 'touchend', 80);
			flushSync();
			expect(draft()).toBeNull();
		});

		it('does not move, buzz or start a reply while Firstmate cannot be messaged', () => {
			const vibrate = vi.fn();
			Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
			firstmateChat.session = { ...firstmateChat.session!, state: 'none', canSend: false };
			flushSync();
			swipe(scout());
			expect(vibrate).not.toHaveBeenCalled();
			expect(draft()).toBeNull();
		});
	});
});

describe('decision forms in the conversation', () => {
	const ASK =
		'Two ways to go.\n\n```decision-form\nWhich should ship?\n- Welcome page, tour behind a link: a link opens it (recommended)\n- Welcome page only\n- (written)\n```';
	const MERGE = 'Checks are green.\n\n```decision-form\nMerge it now?\n- Merge\n- Not yet\n```';
	const show = (...records: ReturnType<typeof record>[]) => {
		firstmateChat.records = [captain('u1', '10', 'How should onboarding work?'), ...records];
		flushSync();
	};
	const forms = () => [...document.querySelectorAll<HTMLElement>('[data-chat-form]')];
	const sentText = () => {
		const [, init] = fetchMock.mock.calls.find(([url]) => url === '/api/firstmate/input')!;
		return JSON.parse((init as RequestInit).body as string).text;
	};

	it('shows a reply’s form as controls under its words, not as the raw block', () => {
		show(firstmate('a1', '11', ASK));
		const bubble = bubbles().find((b) => b.dataset.bubble === 'a1-t')!;
		expect(bubble.textContent!.trim()).toBe('Two ways to go.');
		expect(document.body.textContent).not.toContain('decision-form');
		const [form] = forms();
		expect(form.dataset.chatForm).toBe('open');
		expect(form.textContent).toContain('Which should ship?');
		// Its two options, and the captain's own words.
		expect(
			[...form.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => r.value)
		).toEqual(['o1', 'o2', 'other']);
		// Asked here only: plainly not a decision tracked on the Decisions page.
		expect(form.hasAttribute('data-quick-question')).toBe(true);
		expect(form.textContent).toContain('Quick question · not a tracked decision');
	});

	it('dismisses a quick question with a reason, saying so in the chat', async () => {
		show(firstmate('a1', '11', MERGE));
		const [form] = forms();
		form.querySelector<HTMLButtonElement>('button[data-dismiss]')!.click();
		flushSync();
		form.querySelectorAll<HTMLInputElement>('[data-dismiss-picker] input')[0].click();
		flushSync();
		form.querySelector<HTMLButtonElement>('[data-dismiss-confirm]')!.click();
		flushSync();
		await vi.waitFor(() =>
			expect(sentText()).toBe('Dismissed — for: “Merge it now?”\n\nReason: No longer needed')
		);
		const [after] = forms();
		expect(after.dataset.chatForm).toBe('dismissed');
		expect(after.querySelector('[data-dismissed]')!.textContent).toContain(
			'You dismissed it: No longer needed'
		);
	});

	it('answers a quick question in the captain’s own words', async () => {
		show(firstmate('a1', '11', MERGE));
		const [form] = forms();
		form.querySelector<HTMLButtonElement>('button[data-other]')!.click();
		flushSync();
		const own = form.querySelector<HTMLTextAreaElement>('textarea[data-other-text]')!;
		own.value = 'After the release';
		own.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		form.querySelector<HTMLButtonElement>('[data-other-send]')!.click();
		flushSync();
		await vi.waitFor(() =>
			expect(sentText()).toBe('Decided: After the release — for: “Merge it now?”')
		);
	});

	it('sends the pick as the captain’s message, then shows what was decided', async () => {
		show(firstmate('a1', '11', MERGE));
		const merge = [...forms()[0].querySelectorAll('button')].find((b) =>
			b.textContent!.startsWith('Merge')
		)!;
		merge.click();
		flushSync();
		await vi.waitFor(() => expect(sentText()).toBe('Decided: Merge — for: “Merge it now?”'));
		const [form] = forms();
		expect(form.dataset.chatForm).toBe('answered');
		expect(form.querySelector('[data-decided]')!.textContent).toContain('You decided Merge');
		expect(form.querySelector('button')).toBeNull();
	});

	it('reads what was decided back from the transcript', () => {
		show(
			firstmate('a1', '11', MERGE),
			captain('u2', '12', 'Decided: Not yet — for: “Merge it now?”')
		);
		const [form] = forms();
		expect(form.dataset.chatForm).toBe('answered');
		expect(form.querySelector('[data-decided]')!.textContent).toContain('You decided Not yet');
	});

	describe('stays answered after Firstmate’s next turn, and after a reload', () => {
		const ended = (id: string, at: string) =>
			record(id, at, { type: 'system', subtype: 'turn_duration', durationMs: 1000 });
		const answered = () => {
			const [form] = forms();
			expect(form.dataset.chatForm).toBe('answered');
			expect(form.querySelector('[data-decided]')!.textContent).toContain('You decided Merge');
		};

		it('from the transcript, for an answer typed into the session', () => {
			show(
				firstmate('a1', '11', MERGE),
				ended('d1', '11'),
				captain('u2', '12', 'Decided: Merge — for: “Merge it now?”'),
				firstmate('a2', '13', 'Merging now.')
			);
			answered();
			unmount(app);
			open();
			answered();
		});

		it('from Wheelhouse’s record of the inbox note, for an answer sent there', () => {
			(page.data as Record<string, unknown>).messages = {
				messages: [
					{
						requestId: 'wh-1',
						text: 'Decided: Merge — for: “Merge it now?”',
						taskId: null,
						submittedAt: '2026-10-30T16:12:00.000Z',
						delivery: 'delivered',
						deliveryDetail: null,
						acknowledged: true,
						noteId: 'n1',
						reply: null
					}
				]
			};
			show(firstmate('a1', '11', MERGE), ended('d1', '11'), firstmate('a2', '13', 'Merging now.'));
			answered();
			unmount(app);
			open();
			answered();
		});
	});

	it('sends a written answer in the captain’s words', async () => {
		show(firstmate('a1', '11', '```decision-form\nWhich browsers?\n- (written)\n```'));
		expect(bubbles().find((b) => b.dataset.bubble === 'a1-t')).toBeUndefined();
		const box = forms()[0].querySelector('textarea')!;
		box.value = 'The last two years';
		box.dispatchEvent(new Event('input'));
		flushSync();
		forms()[0]
			.querySelector('form')!
			.dispatchEvent(new Event('submit', { cancelable: true }));
		await vi.waitFor(() =>
			expect(sentText()).toBe('Decided: The last two years — for: “Which browsers?”')
		);
	});

	it('keeps an earlier form answerable on its own once a later one is asked', async () => {
		show(firstmate('a1', '11', ASK), firstmate('a2', '12', MERGE));
		const [earlier, latest] = forms();
		expect(earlier.dataset.chatForm).toBe('open');
		expect(latest.dataset.chatForm).toBe('open');
		const only = [...earlier.querySelectorAll<HTMLInputElement>('input[type="radio"]')][1];
		only.click();
		flushSync();
		const decide = [...earlier.querySelectorAll('button')].find((b) =>
			b.textContent!.trim().startsWith('Decide')
		)!;
		decide.click();
		flushSync();
		await vi.waitFor(() =>
			expect(sentText()).toBe('Decided: Welcome page only — for: “Which should ship?”')
		);
		await vi.waitFor(() => expect(forms()[0].dataset.chatForm).toBe('answered'));
		expect(forms()[1].dataset.chatForm).toBe('open');
	});

	it('leaves a later form in the same turn open when a queued answer to an earlier one lands', () => {
		show(
			firstmate('a1', '11', ASK),
			firstmate('a2', '11', MERGE),
			captain('u2', '12', 'Decided: Welcome page only — for: “Which should ship?”')
		);
		const [earlier, latest] = forms();
		expect(earlier.dataset.chatForm).toBe('answered');
		expect(earlier.querySelector('[data-decided]')!.textContent).toContain(
			'You decided Welcome page only'
		);
		expect(latest.dataset.chatForm).toBe('open');
		expect([...latest.querySelectorAll('button')].some((b) => !b.disabled)).toBe(true);
	});

	it('closes a form a later one with the same question replaced', () => {
		show(firstmate('a1', '11', MERGE), firstmate('a2', '12', `Still green.\n\n${MERGE}`));
		const [replaced, latest] = forms();
		expect(replaced.dataset.chatForm).toBe('replaced');
		expect(replaced.textContent).toContain('A later question from Firstmate replaced this one.');
		expect(
			[...replaced.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')].every(
				(c) => c.disabled
			)
		).toBe(true);
		expect(latest.dataset.chatForm).toBe('open');
	});

	it('opens the form again when an answer that failed to send is dismissed', async () => {
		fetchMock.mockImplementation(async () => new Response('{"error":"down"}', { status: 500 }));
		show(firstmate('a1', '11', MERGE));
		[...forms()[0].querySelectorAll('button')]
			.find((b) => b.textContent!.startsWith('Merge'))!
			.click();
		flushSync();
		await vi.waitFor(() => expect(firstmateChat.pending[0]?.state).toBe('failed'));
		flushSync();
		firstmateChat.dismiss(firstmateChat.pending[0].id);
		flushSync();
		expect(forms()[0].dataset.chatForm).toBe('open');
	});

	it('keeps an example block earlier in the reply in its words', () => {
		show(
			firstmate(
				'a1',
				'11',
				`Like this:\n\n\`\`\`decision-form\nReady?\n- Yes\n- No\n\`\`\`\n\n${MERGE}`
			)
		);
		const bubble = bubbles().find((b) => b.dataset.bubble === 'a1-t')!;
		expect(bubble.textContent).toContain('Ready?');
		expect(bubble.textContent).toContain('Checks are green.');
		expect(forms()).toHaveLength(1);
		expect(forms()[0].textContent).toContain('Merge it now?');
	});

	it('cannot be answered while a Claude Code menu is open in the session', () => {
		show(firstmate('a1', '11', MERGE));
		firstmateChat.session = { ...firstmateChat.session!, menu: { title: 'Manage MCP servers' } };
		flushSync();
		expect([...forms()[0].querySelectorAll('button')].every((b) => b.disabled)).toBe(true);
	});

	it('leaves a block that does not end the reply as it is written', () => {
		show(firstmate('a1', '11', `${MERGE}\n\nThat is how a form looks.`));
		expect(forms()).toHaveLength(0);
	});
});

describe('briefings', () => {
	const plan = `Here is the plan, split so the pieces can land on their own:

- **Export**: a route can be saved as a file from the route screen, with its waypoints and notes.
- **Sharing**: a route gets a read-only link that opens it in the browser for anyone with it.

Both use the same route model, so they will not drift apart, and the builds stay as fast as before.
Next: once export lands, sharing is queued, with a preview before anything goes out to anyone.
Still running alongside: the dark-mode work and the sync scout, and you will hear from both soon.`;

	it('sets a long, structured reply apart as a briefing, headed with the conversation', () => {
		firstmateChat.records = [
			record('t', '09', { type: 'ai-title', aiTitle: 'Planning the next release' }),
			captain('u1', '10', 'Plan the next round of work.'),
			firstmate('a1', '11', plan),
			firstmate('a2', '12', 'Short and plain.')
		];
		open();
		expect(plan.length).toBeGreaterThanOrEqual(500);
		const brief = document.querySelector<HTMLElement>('[data-briefing]')!;
		expect(brief.hasAttribute('data-briefing')).toBe(true);
		expect(brief.querySelector('.brief-tag')!.textContent).toBe('Briefing');
		expect(brief.querySelector('.brief-head')!.textContent).toContain(
			'Firstmate · Planning the next release'
		);
		expect(document.querySelectorAll('[data-briefing]')).toHaveLength(1);
		const plain = bubbles().find((b) => b.textContent?.includes('Short and plain'))!;
		expect(plain.querySelector('.brief-head')).toBeNull();
	});
});

describe('Firstmate waiting on the captain in its terminal', () => {
	const words = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ') ?? '';
	const statusText = () => words(document.body);
	const notice = () => document.querySelector<HTMLElement>('[data-terminal-notice]');
	const signInCard = () => document.querySelector<HTMLElement>('[data-sign-in]');
	const SIGN_IN = {
		url: 'https://claude.com/cai/oauth/authorize?code=true&state=one',
		code: null,
		paste: true,
		note: null,
		signature: 'sig1'
	};

	it('never stays silent: a notice, the status and the composer all say so', () => {
		firstmateChat.session = {
			...firstmateChat.session!,
			terminal: { excerpt: 'OAuth error: Invalid code.\nPress Enter to retry.' }
		};
		flushSync();
		expect(words(notice())).toContain('Firstmate is waiting for you in the terminal');
		expect(notice()?.querySelector('pre')?.textContent).toBe(
			'OAuth error: Invalid code.\nPress Enter to retry.'
		);
		expect(statusText()).toContain('Waiting on you in terminal');
		expect(statusText()).toContain('Firstmate is waiting for you in its terminal.');
	});

	it('opens the terminal from the notice', () => {
		firstmateChat.session = { ...firstmateChat.session!, terminal: { excerpt: '' } };
		flushSync();
		expect(document.querySelector('[data-firstmate-terminal]')).toBeNull();
		[...notice()!.querySelectorAll('button')]
			.find((b) => b.textContent?.includes('Open terminal'))!
			.click();
		flushSync();
		expect(document.querySelector('[data-firstmate-terminal]')).not.toBeNull();
	});

	it('shows another harness’s dialog the chat cannot drive as the same notice once it has stayed', () => {
		const dialog = { title: 'Codex needs attention in its terminal.', canDismiss: false };
		firstmateChat.session = { ...firstmateChat.session!, harness: 'codex', menu: dialog };
		flushSync();
		expect(notice()).toBeNull();
		firstmateChat.session = { ...firstmateChat.session!, terminal: { excerpt: dialog.title } };
		flushSync();
		expect(words(notice())).toContain('Codex is showing something the chat can’t answer');
		expect(notice()?.querySelector('pre')?.textContent).toBe(
			'Codex needs attention in its terminal.'
		);
		expect(document.body.textContent).not.toContain('A Codex menu is open');
	});

	it('keeps a Claude Code menu it can close as a menu, not a wait', () => {
		firstmateChat.session = { ...firstmateChat.session!, menu: { title: 'Manage MCP servers' } };
		flushSync();
		expect(notice()).toBeNull();
		expect(document.body.textContent).toContain('A Claude Code menu is open');
	});

	it('shows a sign-in as a card that sends the code back, and holds chat messages meanwhile', async () => {
		firstmateChat.session = { ...firstmateChat.session!, signIn: SIGN_IN };
		flushSync();
		const card = signInCard()!;
		expect(notice()).toBeNull();
		expect(statusText()).toContain('Waiting on you to sign in');
		expect(statusText()).toContain('Sign in to Claude Code above to send your message.');
		const link = card.querySelector<HTMLAnchorElement>('a')!;
		expect(link.href).toBe(SIGN_IN.url);
		expect(link.target).toBe('_blank');
		expect(link.rel).toContain('noopener');
		const input = card.querySelector('input')!;
		input.value = '  code-from-the-page#state ';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		card
			.querySelector('form')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		const signedIn = () =>
			(fetchMock.mock.calls as [string, RequestInit][]).filter(
				([path]) => path === '/api/firstmate/signin'
			);
		await vi.waitFor(() => expect(signedIn()).toHaveLength(1));
		expect(JSON.parse(signedIn()[0][1].body as string)).toEqual({
			signature: 'sig1',
			code: 'code-from-the-page#state'
		});
		await vi.waitFor(() => expect(words(card)).toContain('Code sent.'));
		// The harness moves on: the card goes, and nothing else waits.
		firstmateChat.session = { ...firstmateChat.session!, signIn: null };
		flushSync();
		expect(signInCard()).toBeNull();
		expect(notice()).toBeNull();
	});

	it('says why a code was not typed', async () => {
		fetchMock.mockResolvedValueOnce(
			new Response(
				JSON.stringify({ message: 'That sign-in is no longer on Firstmate’s screen.' }),
				{
					status: 409
				}
			)
		);
		firstmateChat.session = { ...firstmateChat.session!, signIn: SIGN_IN };
		flushSync();
		const card = signInCard()!;
		const input = card.querySelector('input')!;
		input.value = 'abc';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		card
			.querySelector('form')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await vi.waitFor(() =>
			expect(card.querySelector('[role="alert"]')?.textContent).toContain('no longer on')
		);
	});

	it('shows a device code to enter on the sign-in page, with nothing to paste back', () => {
		firstmateChat.session = {
			...firstmateChat.session!,
			harness: 'codex',
			signIn: {
				...SIGN_IN,
				url: 'https://auth.openai.com/codex/device',
				code: 'ABCD-EFG12',
				paste: false
			}
		};
		flushSync();
		const card = signInCard()!;
		expect(card.querySelector('code')?.textContent).toBe('ABCD-EFG12');
		expect(card.querySelector('input')).toBeNull();
		expect(words(card)).toContain('Codex carries on by itself once you have signed in.');
	});
});

describe('after a Live mode call', () => {
	const BRIEF =
		'Captain’s briefing from a Live mode discussion (6 min):\n\n## Decided\n- Ship the **share links** first.\n\n## Hand-offs from the call\n- Ask the scout about the polyfill.';
	beforeEach(() => {
		(page.data as Record<string, unknown>).features = { discussion: true };
		// What was said in the call, still held by this page.
		liveCall.entries = [
			{ kind: 'notice', id: 'n1', at: '2026-10-30T16:21:00.000Z', text: 'Live mode: a call.' },
			{
				kind: 'captain',
				id: 'c1',
				at: '2026-10-30T16:22:00.000Z',
				text: 'What is the riskiest task?',
				how: 'typed',
				pending: false
			}
		];
		liveCall.endedAt = Date.parse('2026-10-30T16:25:00Z');
		firstmateChat.records = [...firstmateChat.records, captain('u3', '25', BRIEF)];
	});
	afterEach(() => {
		liveCall.entries = [];
		liveCall.endedAt = 0;
		localStorage.clear();
		delete (page.data as Record<string, unknown>).features;
	});

	it('shows only the briefing it sent, never the discussion', () => {
		open();
		expect(document.querySelector('[data-live-notice]')).toBeNull();
		expect(document.querySelector('[data-live-captain]')).toBeNull();
		expect(document.body.textContent).not.toContain('What is the riskiest task?');
		const brief = document.querySelector<HTMLElement>('[data-live-brief-message]')!;
		expect(brief.textContent).toContain('Captain’s briefing · from Live mode');
		expect(brief.textContent).toContain('6 min');
		expect(brief.querySelector('strong')?.textContent).toBe('share links');
		expect(brief.textContent).toContain('Ask the scout about the polyfill.');
		// No discussion kept in this browser: nothing to show.
		expect(brief.querySelector('[data-live-show-discussion]')).toBeNull();
	});

	it('shows the discussion behind the briefing on request, when this browser kept it', () => {
		const body = readBrief(BRIEF)!.body;
		localStorage.setItem(
			'wheelhouse.live.discussions',
			JSON.stringify({
				[briefKey(body)]: {
					at: Date.now(),
					lines: [
						{ who: 'captain', at: '2026-10-30T16:22:00.000Z', text: 'What is the riskiest task?' },
						{ who: 'crew', at: '2026-10-30T16:22:30.000Z', text: 'The share links, by far.' }
					]
				}
			})
		);
		open();
		const show = document.querySelector<HTMLButtonElement>('[data-live-show-discussion]')!;
		expect(show.textContent).toContain('Show the discussion');
		expect(document.querySelector('[data-live-discussion]')).toBeNull();
		show.click();
		flushSync();
		const said = document.querySelector('[data-live-discussion]')!;
		expect(said.textContent).toContain('What is the riskiest task?');
		expect(said.textContent).toContain('The share links, by far.');
	});
});

describe('a long chat', () => {
	const long = (n: number) =>
		Array.from({ length: n }, (_, i) => {
			const m = String(i % 60).padStart(2, '0');
			return [captain(`q${i}`, m, `Question ${i}`), firstmate(`r${i}`, m, `Answer ${i}`)];
		}).flat();
	const drawnIds = () => bubbles().map((b) => b.dataset.bubble);

	it('draws only its latest messages, and more of them each time the captain asks', async () => {
		// More messages than the window holds, fewer than it and one step more.
		const n = WINDOW_ITEMS / 2 + 30;
		firstmateChat.records = long(n);
		open();
		// Only the latest WINDOW_ITEMS are in the page.
		expect(bubbles()).toHaveLength(WINDOW_ITEMS);
		expect(drawnIds().at(-1)).toBe(`r${n - 1}-t`);
		expect(drawnIds()[0]).toBe(`q${n - WINDOW_ITEMS / 2}`);
		const more = [...document.querySelectorAll('button')].find(
			(b) => b.textContent?.trim() === 'Show earlier messages'
		)!;
		expect(more).toBeTruthy();
		more.click();
		// A step back draws the rest of what the page holds.
		expect(WINDOW_STEP).toBeGreaterThanOrEqual(2 * n - WINDOW_ITEMS);
		await vi.waitFor(() => expect(bubbles()).toHaveLength(2 * n), { timeout: 5000 });
		expect(drawnIds()[0]).toBe('q0');
		expect(drawnIds().at(-1)).toBe(`r${n - 1}-t`);
		// The first message drawn shows who sent it.
		expect(document.querySelector('[data-bubble]')?.closest('.msg')?.className).not.toContain(
			'msg-grouped'
		);
	}, 30_000);

	it('shows a search result far back with a page around it, reading on as asked', async () => {
		const n = WINDOW_ITEMS * 2;
		firstmateChat.records = long(n);
		fetchMock.mockImplementation(async (url: string) =>
			String(url).startsWith('/api/firstmate/chat/search')
				? Response.json({
						available: true,
						hits: [
							{
								uuid: 'q5',
								bubble: 'q5',
								session: 's',
								at: '2026-10-30T16:05:00.000Z',
								who: 'captain',
								snippet: 'Question 5'
							}
						]
					})
				: new Response('{}', { status: 200 })
		);
		open();
		document.querySelector<HTMLButtonElement>('[aria-label="Search the chat history"]')!.click();
		flushSync();
		const box = document.querySelector<HTMLInputElement>(
			'input[aria-label="Search the chat history"]'
		)!;
		box.value = 'Question 5';
		box.dispatchEvent(new Event('input', { bubbles: true }));
		const result = await vi.waitFor(() => {
			const b = [
				...document.querySelectorAll<HTMLButtonElement>('[data-chat-search] li button')
			][0];
			expect(b).toBeTruthy();
			return b;
		});
		result.click();
		await vi.waitFor(() => expect(bubble('q5')).not.toBeNull());
		// A page around it, not the whole chat after it, and the way on from there.
		expect(bubbles().length).toBeLessThanOrEqual(WINDOW_ITEMS + 3);
		expect(drawnIds()).not.toContain(`r${n - 1}-t`);
		const later = document.querySelector<HTMLButtonElement>('[data-chat-later]')!;
		expect(later).toBeTruthy();
		later.click();
		flushSync();
		expect(bubbles().length).toBeGreaterThan(WINDOW_ITEMS);
		// The way down goes back to the latest.
		document.querySelector<HTMLButtonElement>('[data-chat-latest]')!.click();
		await vi.waitFor(() => expect(bubble(`r${n - 1}-t`)).not.toBeNull());
		expect(document.querySelector('[data-chat-later]')).toBeNull();
	}, 30_000);

	it('draws a short chat whole, with no way back to offer', () => {
		firstmateChat.records = long(10);
		open();
		expect(bubbles()).toHaveLength(20);
		expect(
			[...document.querySelectorAll('button')].some(
				(b) => b.textContent?.trim() === 'Show earlier messages'
			)
		).toBe(false);
	});
});

describe('@ mentions in a captain’s several team fleets', () => {
	const NOW = Date.parse('2026-10-30T16:25:00Z');
	const from = async (fleet: string, login: string, name: string) => {
		const { parseNotification } = await import('$lib/notifications');
		return parseNotification(
			{
				id: `ntf_${login.padEnd(10, 'x')}`,
				seq: 1,
				kind: 'note',
				title: `Hello from ${name}`,
				body: '',
				source: {
					type: 'ship',
					member: { id: `u-${login}`, name, login },
					ship: { id: `m-${login}`, name: `${login}-mbp` },
					via: 'manual'
				},
				about: {},
				to: { fleet: true },
				actions: [],
				at: NOW,
				expiresAt: null,
				state: 'open',
				stateAt: NOW,
				task: null
			},
			fleet
		)!;
	};
	const type = (text: string) => {
		const editor = document.querySelector<HTMLElement>('[role="textbox"]')!;
		const node = document.createTextNode(text);
		editor.append(node);
		const range = document.createRange();
		range.setStart(node, text.length);
		range.collapse(true);
		window.getSelection()!.removeAllRanges();
		window.getSelection()!.addRange(range);
		editor.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
	};
	const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')];

	beforeEach(async () => {
		const { live } = await import('$lib/client/live.svelte');
		live.notifications = {
			schema: 'wheelhouse-notifications.v1',
			on: true,
			problem: null,
			// The selected fleet is neither the first nor the last one sent to (none yet).
			fleets: [
				{ slug: 'harbour-labs', name: 'Harbour Labs' },
				{ slug: 'larkspur', name: 'Larkspur Market' }
			],
			notifications: [
				await from('harbour-labs', 'nina', 'Nina Park'),
				await from('larkspur', 'priya', 'Priya Nair')
			],
			asks: []
		};
		(page.data as Record<string, unknown>).fleetChip = {
			paired: true,
			list: null,
			error: null,
			current: { slug: 'larkspur', name: 'Larkspur Market' }
		};
		open();
	});
	afterEach(async () => {
		const { live } = await import('$lib/client/live.svelte');
		live.notifications = null;
		delete (page.data as Record<string, unknown>).fleetChip;
	});

	it('tells the selected fleet, offering only its people, without asking which', async () => {
		type('@');
		expect(options().map((o) => o.textContent?.trim().split(/\s+/)[0])).toEqual([
			'@fleet',
			'@priya'
		]);
		options()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		flushSync();
		expect(document.querySelector('[data-fleet-which]')).toBeNull();
		expect(document.querySelector('[data-fleet-in]')?.textContent?.trim()).toBe(
			'in Larkspur Market'
		);
		type('is staging up?');
		fetchMock.mockClear();
		document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click();
		await vi.waitFor(() =>
			expect(fetchMock).toHaveBeenCalledWith('/api/fleet/notifications', expect.anything())
		);
		const [, init] = fetchMock.mock.calls.find((c) => c[0] === '/api/fleet/notifications')!;
		expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({
			to: { fleet: true },
			title: 'is staging up?',
			fleet: 'larkspur'
		});
	});

	it('follows the fleet selected in the header: switching once moves the mention and its people', () => {
		(page.data as Record<string, unknown>).fleetChip = {
			paired: true,
			list: null,
			error: null,
			current: { slug: 'harbour-labs', name: 'Harbour Labs' }
		};
		unmount(app);
		open();
		type('@');
		expect(options().map((o) => o.textContent?.trim().split(/\s+/)[0])).toEqual([
			'@fleet',
			'@nina'
		]);
		options()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		flushSync();
		expect(document.querySelector('[data-fleet-in]')?.textContent?.trim()).toBe('in Harbour Labs');
	});

	it('never asks which fleet while none is selected: it says to select one in the header', () => {
		(page.data as Record<string, unknown>).fleetChip = {
			paired: true,
			list: null,
			error: null,
			current: null
		};
		unmount(app);
		open();
		type('@');
		options()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		flushSync();
		expect(document.querySelector('[data-fleet-which]')).toBeNull();
		expect(document.querySelector('[data-fleet-in]')).toBeNull();
		expect(document.querySelector('[data-fleet-unpicked]')).not.toBeNull();
	});
});
