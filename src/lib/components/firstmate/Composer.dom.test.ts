import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachments } from '$lib/client/attach.svelte';
import { dictation } from '$lib/voice/dictation.svelte';
import { setDictationEngine, webSpeechEngine } from '$lib/voice/engine';
import { FakeEngine } from '$lib/voice/fake-engine';

vi.mock('$app/state', () => ({ page: { data: {} } }));

const { default: Composer } = await import('./Composer.svelte');

let engine: FakeEngine;
let app: ReturnType<typeof mount>;
let fetchMock: ReturnType<typeof vi.fn>;

const editor = () => document.querySelector<HTMLElement>('[role="textbox"]')!;
const mic = () =>
	document.querySelector<HTMLButtonElement>(
		'button[aria-label="Dictate a message"], button[aria-label="Stop dictating"]'
	)!;
const send = () => document.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
const click = (el: HTMLElement) => {
	el.click();
	flushSync();
};
const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit) => {
	editor().dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
	flushSync();
};
const shortcut = { code: 'Space', key: ' ', ctrlKey: true, shiftKey: true };
const sent = () =>
	fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string).text);

beforeEach(() => {
	engine = new FakeEngine();
	setDictationEngine(engine);
	localStorage.clear();
	fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
	vi.stubGlobal('fetch', fetchMock);
	document.body.innerHTML = '';
	app = mount(Composer, {
		target: document.body,
		props: { via: 'session', reason: null, working: false, token: 't', commands: [] }
	});
	flushSync();
});

afterEach(() => {
	dictation.cancel();
	dictation.dismiss();
	unmount(app);
	setDictationEngine(webSpeechEngine);
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('while a menu is open in the session', () => {
	beforeEach(() => {
		unmount(app);
		document.body.innerHTML = '';
		app = mount(Composer, {
			target: document.body,
			props: {
				via: 'session',
				reason: null,
				working: false,
				held: 'Close the Claude Code menu above to send your message.',
				token: 't',
				commands: []
			}
		});
		flushSync();
	});

	it('keeps the message in the box instead of typing it into the menu', () => {
		editor().textContent = 'what is running?';
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		expect(send().disabled).toBe(true);
		key('keydown', { key: 'Enter' });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(editor().textContent).toBe('what is running?');
		expect(document.querySelector('[data-held]')?.textContent).toBe(
			'Close the Claude Code menu above to send your message.'
		);
	});
});

describe('dictating into the composer', () => {
	it('shows words live as they are heard, the forming guess apart, and never sends', () => {
		click(mic());
		expect(engine.starts).toBe(1);
		expect(mic().getAttribute('aria-pressed')).toBe('true');
		expect(document.querySelector('[data-dictation-time]')?.textContent).toBe('0:00');

		engine.hear('', 'check the');
		flushSync();
		expect(editor().textContent).toBe('check the');
		expect(editor().querySelector('.dictation-forming')?.textContent).toBe('check the');
		expect(send().disabled).toBe(false);

		engine.hear(' check the build', ' on main');
		flushSync();
		expect(editor().textContent).toBe('check the build on main');
		expect(editor().querySelector('.dictation-forming')?.textContent).toBe(' on main');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('keeps the words as plain, editable text when stopped', () => {
		click(mic());
		engine.hear('check the build');
		click(mic());
		expect(engine.stops).toBe(1);
		expect(document.querySelector('[data-dictation-time]')?.textContent).toBe('Finishing…');
		engine.hear('check the build please');
		engine.end();
		flushSync();
		expect(editor().textContent).toBe('check the build please');
		expect(editor().querySelector('[data-dictation]')).toBeNull();
		expect(mic().getAttribute('aria-label')).toBe('Dictate a message');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('adds to what is already typed, with a space between', () => {
		editor().textContent = 'Firstmate,';
		click(mic());
		engine.hear('pause the docs task');
		engine.end();
		flushSync();
		expect(editor().textContent).toBe('Firstmate, pause the docs task');
	});

	it('puts the box back as it was on Esc', () => {
		editor().textContent = 'Hello';
		click(mic());
		engine.hear('this will be dropped');
		flushSync();
		key('keydown', { key: 'Escape' });
		expect(editor().textContent).toBe('Hello');
		expect(engine.aborts).toBe(1);
		expect(mic().getAttribute('aria-pressed')).toBe('false');
	});

	it('puts back selected text that the words would have replaced on Esc', () => {
		editor().textContent = 'Hello foo';
		const range = document.createRange();
		range.setStart(editor().firstChild!, 6);
		range.setEnd(editor().firstChild!, 9);
		window.getSelection()!.removeAllRanges();
		window.getSelection()!.addRange(range);
		click(mic());
		engine.hear('bar');
		flushSync();
		expect(editor().textContent).toBe('Hello bar');
		key('keydown', { key: 'Escape' });
		expect(editor().textContent).toBe('Hello foo');
	});

	it('sends dictated words only when the captain presses Enter', async () => {
		click(mic());
		engine.hear('ship it', ' now');
		flushSync();
		key('keydown', { key: 'Enter' });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(sent()).toEqual(['ship it now']);
		expect(engine.on).toBeNull();
	});

	it('hands the box back to typing on any other key', () => {
		click(mic());
		engine.hear('fix the', ' tests');
		flushSync();
		key('keydown', { key: 'a' });
		expect(mic().getAttribute('aria-pressed')).toBe('false');
		expect(editor().textContent).toBe('fix the tests');
		expect(editor().querySelector('[data-dictation]')).toBeNull();
	});

	it('toggles with Ctrl/⌘+Shift+Space, and listens only while held when held down', () => {
		vi.useFakeTimers();
		key('keydown', shortcut);
		key('keyup', shortcut);
		expect(engine.starts).toBe(1);
		expect(dictation.phase).toBe('listening');
		key('keydown', shortcut);
		expect(engine.stops).toBe(1);
		engine.end();
		flushSync();

		key('keydown', shortcut);
		expect(engine.starts).toBe(2);
		vi.advanceTimersByTime(1000);
		key('keyup', { code: 'ShiftLeft', key: 'Shift', ctrlKey: true });
		expect(engine.stops).toBe(2);
	});

	it('says plainly when the browser cannot dictate', () => {
		engine.available = false;
		click(mic());
		expect(engine.starts).toBe(0);
		expect(document.querySelector('[data-dictation-problem]')?.textContent).toMatch(
			/cannot turn speech into text/
		);
	});

	it('says plainly when the microphone is blocked', () => {
		engine.failWith = 'blocked';
		click(mic());
		flushSync();
		expect(document.querySelector('[data-dictation-problem]')?.textContent).toMatch(
			/microphone is blocked/
		);
		expect(mic().getAttribute('aria-pressed')).toBe('false');
		expect(editor().textContent).toBe('');
	});

	it('says once, before first use, where the audio goes', () => {
		engine.privacyNote = 'Chrome sends what you say to Google.';
		click(mic());
		expect(engine.starts).toBe(0);
		const note = document.querySelector('[data-dictation-note]');
		expect(note?.textContent).toMatch(/Google/);
		click([...note!.querySelectorAll('button')].find((b) => b.textContent === 'Start dictating')!);
		expect(engine.starts).toBe(1);
		click(mic());
		engine.end();
		flushSync();
		click(mic());
		expect(engine.starts).toBe(2);
		expect(document.querySelector('[data-dictation-note]')).toBeNull();
	});
});

describe('dictating with the browser’s own recognizer', () => {
	/** A stand-in for the browser's SpeechRecognition that the test feeds results to. */
	class FakeRecognition {
		static last: FakeRecognition | null = null;
		onresult: ((e: unknown) => void) | null = null;
		onerror: ((e: { error: string }) => void) | null = null;
		onend: (() => void) | null = null;
		constructor() {
			FakeRecognition.last = this;
		}
		start() {}
		stop() {
			this.onend?.();
		}
		abort() {}
		/** Deliver the session's whole result list, as the browser does on every event. */
		results(...list: [transcript: string, final: boolean][]) {
			const results = list.map(([transcript, isFinal]) =>
				Object.assign([{ transcript }], { isFinal })
			);
			this.onresult?.({ results });
			flushSync();
		}
	}

	beforeEach(() => {
		setDictationEngine(webSpeechEngine);
		localStorage.setItem('wheelhouse.voice.noted', '1');
		vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
	});

	it('writes the words once when a phone repeats everything heard so far in each result', () => {
		// Chrome on Android (and Safari on iPhone) send every new result with the
		// whole utterance so far, rather than only the new words as desktop Chrome does.
		click(mic());
		const r = FakeRecognition.last!;
		r.results(['yeah but', false]);
		r.results(['yeah but I just', true]);
		r.results(['yeah but I just', true], ['yeah but I just opened', false]);
		expect(editor().textContent).toBe('yeah but I just opened');
		expect(editor().querySelector('.dictation-forming')?.textContent).toBe(' opened');
		r.results(
			['yeah but I just', true],
			['yeah but I just opened this', true],
			['Yeah, but I just opened this on my mobile', true]
		);
		click(mic());
		expect(editor().textContent).toBe('Yeah, but I just opened this on my mobile');
	});

	it('still joins the separate phrases a desktop browser sends', () => {
		click(mic());
		const r = FakeRecognition.last!;
		r.results(['check the build', true], [' on main', false]);
		expect(editor().textContent).toBe('check the build on main');
		r.results(['check the build', true], [' on main', true], [' please', false]);
		click(mic());
		expect(editor().textContent).toBe('check the build on main please');
	});
});

describe('on a phone', () => {
	// Phone-only styles hide what these classes name; the desktop shows both buttons.
	const phoneHidden = (el: Element) => el.closest('.max-md\\:hidden') !== null;
	const type = (text: string) => {
		editor().textContent = text;
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
	};

	it('shows the mic until there are words, then Send in its place', () => {
		expect(phoneHidden(mic())).toBe(false);
		expect(phoneHidden(send())).toBe(true);
		type('ship it');
		expect(phoneHidden(mic())).toBe(true);
		expect(phoneHidden(send())).toBe(false);
	});

	it('keeps the mic while dictating, so it can be stopped', () => {
		click(mic());
		engine.hear('ship it');
		flushSync();
		expect(phoneHidden(mic())).toBe(false);
	});

	it('gives a short hint that fits beside the buttons', () => {
		expect(editor().dataset.placeholderShort).toBe('Message Firstmate');
	});

	it('puts Attach files and the key behind one +', () => {
		const onvault = vi.fn();
		unmount(app);
		document.body.innerHTML = '';
		app = mount(Composer, {
			target: document.body,
			props: { via: 'session', reason: null, working: false, token: 't', commands: [], onvault }
		});
		flushSync();
		const plus = document.querySelector<HTMLButtonElement>(
			'button[aria-label="Attach files or add a secret"]'
		)!;
		expect(phoneHidden(document.querySelector('button[aria-label="Attach files"]')!)).toBe(true);
		click(plus);
		const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
		expect(items.map((b) => b.textContent?.trim())).toEqual(['Attach files', 'Add a secret']);
		click(items[1]);
		expect(onvault).toHaveBeenCalledOnce();
		expect(document.querySelector('[data-composer-extras]')).toBeNull();
	});
});

describe('replying to a message', () => {
	let cancelled: number;

	beforeEach(() => {
		unmount(app);
		document.body.innerHTML = '';
		cancelled = 0;
		app = mount(Composer, {
			target: document.body,
			props: {
				via: 'session',
				reason: null,
				working: false,
				token: 't',
				commands: [],
				reply: { who: 'firstmate', snippet: 'Queued for 3.0.' },
				oncancelreply: () => cancelled++
			}
		});
		flushSync();
	});

	it('shows what is being answered above the box', () => {
		const draft = document.querySelector('[aria-label="Replying to a message"]');
		expect(draft?.textContent).toMatch(/Replying to Firstmate/);
		expect(draft?.textContent).toMatch(/Queued for 3\.0\./);
	});

	it('sends the quote with the captain’s words, then lets the reply go', async () => {
		editor().textContent = 'And onboarding?';
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		key('keydown', { key: 'Enter' });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(sent()).toEqual(['> Replying to Firstmate: “Queued for 3.0.”\n\nAnd onboarding?']);
		expect(cancelled).toBe(1);
	});

	it('sends a slash command as a plain command, without the quote, and lets the reply go', async () => {
		editor().textContent = '/compact';
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		key('keydown', { key: 'Enter' });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(sent()).toEqual(['/compact']);
		expect(cancelled).toBe(1);
	});

	it.each([
		['! ls -la', '! ls -la'],
		['  ! ls', '! ls'],
		['/help', '/help']
	])('sends %j as a plain command, without the quote', async (typed, out) => {
		editor().textContent = typed;
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		key('keydown', { key: 'Enter' });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(sent()).toEqual([out]);
	});

	it('cancels with its button or Escape', () => {
		click(document.querySelector<HTMLButtonElement>('button[aria-label="Cancel the reply"]')!);
		expect(cancelled).toBe(1);
		key('keydown', { key: 'Escape' });
		expect(cancelled).toBe(2);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('sending in a thread', () => {
	beforeEach(() => {
		unmount(app);
		document.body.innerHTML = '';
		app = mount(Composer, {
			target: document.body,
			props: {
				via: 'session',
				reason: null,
				working: false,
				token: 't',
				commands: [],
				thread: { topic: 'lumen', name: 'Lumen', hue: null }
			}
		});
		flushSync();
	});

	it.each([
		['ship it', '[project lumen] ship it'],
		['! ls -la', '! ls -la'],
		['  ! ls', '! ls'],
		['/help', '/help'],
		['  /help', '/help']
	])('sends %j as %j', async (typed, out) => {
		editor().textContent = typed;
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		key('keydown', { key: 'Enter' });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
		expect(sent()).toEqual([out]);
	});
});

describe('attaching files', () => {
	/** Stands in for the browser's upload: each request waits until the test answers it. */
	class FakeXhr {
		static all: FakeXhr[] = [];
		headers: Record<string, string> = {};
		url = '';
		body: unknown = null;
		status = 0;
		responseText = '';
		aborted = false;
		upload: { onprogress: ((e: ProgressEvent) => void) | null } = { onprogress: null };
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		open(_m: string, url: string) {
			this.url = url;
		}
		setRequestHeader(k: string, v: string) {
			this.headers[k.toLowerCase()] = v;
		}
		send(body: unknown) {
			this.body = body;
			FakeXhr.all.push(this);
		}
		abort() {
			this.aborted = true;
		}
		answer(status: number, body: unknown) {
			this.status = status;
			this.responseText = JSON.stringify(body);
			this.onload?.();
			flushSync();
		}
	}

	const DIR = '/home/me/.local/state/wheelhouse/uploads/2026-10-31';
	const savedAs = (name: string, size: number, type: string, id = '0a1b2c3d4e5f') => ({
		path: `${DIR}/${id}/${name}`,
		name,
		size,
		type
	});
	const input = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
	const rows = () => [...document.querySelectorAll('[aria-label="Attached files"] li')];
	const pick = (...files: File[]) => {
		Object.defineProperty(input(), 'files', { value: files, configurable: true });
		input().dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
	};

	beforeEach(() => {
		attachments.drafts = [];
		FakeXhr.all = [];
		vi.stubGlobal('XMLHttpRequest', FakeXhr);
		vi.stubGlobal(
			'URL',
			Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} })
		);
	});

	it('uploads a picked file at once with the session token, then sends its line', async () => {
		pick(new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' }));
		expect(FakeXhr.all).toHaveLength(1);
		const xhr = FakeXhr.all[0];
		expect(xhr.url).toBe('/api/firstmate/uploads');
		expect(xhr.headers['x-wheelhouse-session']).toBe('t');
		expect(xhr.headers['x-wheelhouse-filename']).toBe('report.pdf');
		expect(rows()[0].textContent).toMatch(/report\.pdf.*Uploading/);
		// Send waits for the upload.
		expect(send().disabled).toBe(true);
		key('keydown', { key: 'Enter' });
		expect(fetchMock).not.toHaveBeenCalled();

		xhr.answer(201, savedAs('report.pdf', 8, 'application/pdf'));
		expect(rows()[0].textContent).toMatch(/report\.pdf\s*PDF · 8 B/);
		expect(send().disabled).toBe(false);

		editor().textContent = 'Please read this';
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		key('keydown', { key: 'Enter' });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(sent()).toEqual([
			`Please read this\n[attached file ${DIR}/0a1b2c3d4e5f/report.pdf — report.pdf, 8 B, application/pdf]`
		]);
		expect(rows()).toHaveLength(0);
	});

	it('sends files on their own, without words', async () => {
		pick(new File(['hi'], 'a.txt', { type: 'text/plain' }));
		FakeXhr.all[0].answer(201, savedAs('a.txt', 2, 'text/plain'));
		click(send());
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(sent()[0]).toMatch(/^\[attached file .*a\.txt — a\.txt, 2 B, text\/plain\]$/);
	});

	it('sends a reply’s quote first, then the words, then the file lines', async () => {
		unmount(app);
		document.body.innerHTML = '';
		app = mount(Composer, {
			target: document.body,
			props: {
				via: 'session',
				reason: null,
				working: false,
				token: 't',
				commands: [],
				reply: { who: 'firstmate', snippet: 'Queued for 3.0.' },
				oncancelreply: () => {}
			}
		});
		flushSync();
		pick(new File(['hi'], 'a.txt', { type: 'text/plain' }));
		FakeXhr.all[0].answer(201, savedAs('a.txt', 2, 'text/plain'));
		editor().textContent = 'Here it is';
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		key('keydown', { key: 'Enter' });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(sent()).toEqual([
			`> Replying to Firstmate: “Queued for 3.0.”\n\nHere it is\n[attached file ${DIR}/0a1b2c3d4e5f/a.txt — a.txt, 2 B, text/plain]`
		]);
	});

	it('attaches a pasted image under a readable name instead of typing it', () => {
		const data = new DataTransfer();
		data.items.add(new File(['png'], 'image.png', { type: 'image/png' }));
		editor().dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
		flushSync();
		expect(FakeXhr.all).toHaveLength(1);
		expect(decodeURIComponent(FakeXhr.all[0].headers['x-wheelhouse-filename'])).toMatch(
			/^Pasted image \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}\.png$/
		);
		expect(rows()[0].querySelector('img')).not.toBeNull();
		expect(editor().textContent).toBe('');
	});

	it('keeps the name of a pasted file that has its own', () => {
		const data = new DataTransfer();
		data.items.add(new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' }));
		editor().dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
		flushSync();
		expect(FakeXhr.all).toHaveLength(1);
		expect(decodeURIComponent(FakeXhr.all[0].headers['x-wheelhouse-filename'])).toBe('report.pdf');
	});

	it('types pasted text rather than attaching the picture of it the clipboard also holds', () => {
		// happy-dom has no execCommand; stand in for the browser typing the text.
		Object.defineProperty(document, 'execCommand', {
			configurable: true,
			value: (_: string, __: boolean, text: string) => {
				editor().textContent += text;
				return true;
			}
		});
		const data = new DataTransfer();
		data.setData('text/plain', 'A1\tB1');
		data.items.add(new File(['png'], 'image.png', { type: 'image/png' }));
		editor().dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
		);
		flushSync();
		expect(FakeXhr.all).toHaveLength(0);
		expect(rows()).toHaveLength(0);
		expect(editor().textContent).toBe('A1\tB1');
		delete (document as { execCommand?: unknown }).execCommand;
	});

	it('refuses a file over the limit without uploading it, saying why', () => {
		const big = new File(['x'], 'huge.mov', { type: 'video/quicktime' });
		Object.defineProperty(big, 'size', { value: 26 * 1024 * 1024 });
		pick(big);
		expect(FakeXhr.all).toHaveLength(0);
		expect(rows()[0].textContent).toMatch(/Too large · 25 MB at most/);
		expect(send().disabled).toBe(true);
	});

	it('shows why an upload failed, keeps it out of the message, and lets it be removed', async () => {
		pick(
			new File(['a'], 'ok.txt', { type: 'text/plain' }),
			new File(['b'], 'bad.txt', { type: 'text/plain' })
		);
		FakeXhr.all[0].answer(201, savedAs('ok.txt', 1, 'text/plain'));
		FakeXhr.all[1].answer(500, { message: 'Wheelhouse could not save the file.' });
		expect(rows()[1].textContent).toMatch(/could not save the file/);
		click(send());
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
		expect(sent()[0]).toMatch(/ok\.txt/);
		expect(sent()[0]).not.toMatch(/bad\.txt/);
		expect(rows()).toHaveLength(1);
		click(document.querySelector<HTMLButtonElement>('button[aria-label="Remove bad.txt"]')!);
		expect(rows()).toHaveLength(0);
	});

	it('stops an upload still under way when its file is removed', () => {
		pick(new File(['a'], 'slow.txt', { type: 'text/plain' }));
		click(document.querySelector<HTMLButtonElement>('button[aria-label="Remove slow.txt"]')!);
		expect(FakeXhr.all[0].aborted).toBe(true);
		expect(rows()).toHaveLength(0);
	});
});

describe('the / menu', () => {
	const commands = [
		{ name: 'bearings', description: 'Catch up.', source: 'firstmate' as const },
		{ name: 'review', description: 'My review.', source: 'personal' as const },
		{
			name: 'superpowers:brainstorming',
			description: 'Think first.',
			source: 'plugin' as const,
			plugin: 'superpowers'
		},
		{
			name: 'mattpocock:review-pr',
			description: 'Review.',
			source: 'plugin' as const,
			plugin: 'mattpocock'
		},
		{ name: 'compact', description: 'Summarise.', source: 'builtin' as const }
	];

	function type(text: string) {
		const node = document.createTextNode(text);
		editor().replaceChildren(node);
		const range = document.createRange();
		range.setStart(node, text.length);
		range.collapse(true);
		window.getSelection()!.removeAllRanges();
		window.getSelection()!.addRange(range);
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
	}
	const menu = () =>
		[...document.querySelectorAll('[role="listbox"] > *')].map((el) =>
			el.getAttribute('role') === 'option'
				? (el.textContent ?? '').trim().split(/\s+/)[0]
				: `# ${el.textContent?.trim()}`
		);

	beforeEach(() => {
		unmount(app);
		document.body.innerHTML = '';
		app = mount(Composer, {
			target: document.body,
			props: { via: 'session', reason: null, working: false, token: 't', commands }
		});
		flushSync();
	});

	it('heads each source, and each plugin by name', () => {
		type('/');
		expect(menu()).toEqual([
			'# Firstmate',
			'/bearings',
			'# Personal',
			'/review',
			'# Plugin superpowers',
			'/superpowers:brainstorming',
			'# Plugin mattpocock',
			'/mattpocock:review-pr',
			'# Built-in',
			'/compact'
		]);
	});

	it('keeps each group together while searching, and matches on the command name only', () => {
		type('/rev');
		expect(menu()).toEqual([
			'# Personal',
			'/review',
			'# Plugin mattpocock',
			'/mattpocock:review-pr'
		]);
		type('/superpowers');
		expect(menu()).toEqual(['# Plugin superpowers', '/superpowers:brainstorming']);
		type('/personal');
		expect(menu()).toEqual([]);
		type('/built');
		expect(menu()).toEqual([]);
	});
});

describe('@ mentioning the fleet', () => {
	let told: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
	function type(text: string) {
		const node = document.createTextNode(text);
		editor().append(node);
		const range = document.createRange();
		range.setStart(node, text.length);
		range.collapse(true);
		window.getSelection()!.removeAllRanges();
		window.getSelection()!.addRange(range);
		editor().dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
	}
	const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')];

	beforeEach(() => {
		unmount(app);
		document.body.innerHTML = '';
		told = vi.fn<() => Promise<boolean>>(async () => true);
		app = mount(Composer, {
			target: document.body,
			props: {
				via: 'session',
				reason: null,
				working: false,
				token: 't',
				commands: [],
				ontellfleet: told,
				fleetPeople: [{ login: 'maya', name: 'Maya Chen' }],
				fleetKind: 'review'
			}
		});
		flushSync();
	});

	it('offers the fleet and its people, and sends a mentioning message to them as the kind picked', async () => {
		type('@');
		expect(options().map((o) => o.textContent?.trim().split(/\s+/)[0])).toEqual([
			'@fleet',
			'@maya'
		]);
		options()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		flushSync();
		expect(editor().querySelector('[data-mention]')?.textContent).toBe('@fleet');
		const as = document.querySelector<HTMLSelectElement>('[data-fleet-kind]')!;
		expect(as.value).toBe('review');
		as.value = 'question';
		as.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		type('is staging up?');
		click(send());
		await vi.waitFor(() => expect(told).toHaveBeenCalled());
		expect(told).toHaveBeenCalledWith({
			to: { fleet: true },
			kind: 'question',
			words: 'is staging up?'
		});
		expect(fetchMock).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(editor().textContent).toBe(''));
		expect(document.querySelector('[data-fleet-mention]')).toBeNull();
	});

	it('tells the fleet the captain is looking at, never asking which, whatever was sent last', async () => {
		unmount(app);
		document.body.innerHTML = '';
		app = mount(Composer, {
			target: document.body,
			props: {
				via: 'session',
				reason: null,
				working: false,
				token: 't',
				commands: [],
				ontellfleet: told,
				fleets: [
					{ slug: 'org_core', name: 'Core Wheelhouse' },
					{ slug: 'org_test', name: 'Test' }
				],
				fleetCurrent: 'org_test',
				fleetIn: 'org_core'
			}
		});
		flushSync();
		type('@');
		options()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		flushSync();
		expect(document.querySelector('[data-fleet-which]')).toBeNull();
		expect(document.querySelector('[data-fleet-in]')?.textContent?.trim()).toBe('in Test');
		type('shipping today');
		click(send());
		await vi.waitFor(() => expect(told).toHaveBeenCalled());
		expect(told).toHaveBeenCalledWith({
			to: { fleet: true },
			kind: 'note',
			words: 'shipping today',
			fleet: 'org_test'
		});
	});

	it('asks which fleet when the captain is in several and none is selected, starting at the current one', async () => {
		unmount(app);
		document.body.innerHTML = '';
		app = mount(Composer, {
			target: document.body,
			props: {
				via: 'session',
				reason: null,
				working: false,
				token: 't',
				commands: [],
				ontellfleet: told,
				fleets: [
					{ slug: 'org_core', name: 'Core Wheelhouse' },
					{ slug: 'org_test', name: 'Test' }
				],
				fleetIn: 'org_test'
			}
		});
		flushSync();
		type('@');
		options()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		flushSync();
		const which = document.querySelector<HTMLSelectElement>('[data-fleet-which]')!;
		expect([...which.options].map((o) => o.textContent)).toEqual(['Core Wheelhouse', 'Test']);
		expect(which.value).toBe('org_test');
		which.value = 'org_core';
		which.dispatchEvent(new Event('change', { bubbles: true }));
		flushSync();
		type('shipping today');
		click(send());
		await vi.waitFor(() => expect(told).toHaveBeenCalled());
		expect(told).toHaveBeenCalledWith({
			to: { fleet: true },
			kind: 'note',
			words: 'shipping today',
			fleet: 'org_core'
		});
	});

	it('asks no fleet of a captain in one', () => {
		type('@');
		options()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
		flushSync();
		expect(document.querySelector('[data-fleet-which]')).toBeNull();
	});

	it('leaves a message without a mention for Firstmate', async () => {
		type('hello');
		click(send());
		await vi.waitFor(() => expect(sent()).toContain('hello'));
		expect(told).not.toHaveBeenCalled();
	});
});

describe('holding Space over the chat', () => {
	beforeEach(() => {
		unmount(app);
		document.body.innerHTML = '<section id="chat"></section>';
		const area = document.getElementById('chat')!;
		app = mount(Composer, {
			target: area,
			props: {
				via: 'session',
				reason: null,
				working: false,
				token: 't',
				commands: [],
				talkArea: area
			}
		});
		flushSync();
		area.dispatchEvent(new Event('pointerenter'));
		vi.useFakeTimers();
	});

	it('dictates after two seconds and sends when Space is let go', async () => {
		key('keydown', { code: 'Space', key: ' ' });
		vi.advanceTimersByTime(1999);
		expect(engine.starts).toBe(0);
		vi.advanceTimersByTime(1);
		flushSync();
		expect(engine.starts).toBe(1);
		expect(document.querySelector('[data-dictation-time]')?.textContent).toContain(
			'let go of Space to send'
		);
		engine.hear('ship it');
		key('keyup', { code: 'Space', key: ' ' });
		engine.end();
		await vi.waitFor(() => expect(sent()).toEqual(['ship it']));
	});
});
