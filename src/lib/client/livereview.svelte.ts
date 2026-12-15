import {
	aboutWhat,
	approvalMessage,
	askedTheScribe,
	mmss,
	packMessage,
	plainNote,
	quickPack,
	REVIEW_ANSWER_ID,
	reviewResultIn,
	timelineLines,
	type Note,
	type Pack,
	type PackIssue,
	type PagePart,
	type Remark,
	type ReviewEvent,
	type Turn
} from '$lib/livereview';
import type { InboxCard, InboxView } from '$lib/inbox';
import { addressRewrites } from './addresses.svelte';
import { sendToInbox } from './chat.svelte';
import { SESSION_HEADER } from './messages';

/**
 * One live review session (see lib/livereview.ts), run by the review's panel
 * on the page under review (ReviewDock, framed by the recorder the proxy adds
 * to the page): the recorder's messages, comments on a part the captain
 * picked, push-to-talk with the browser's speech recogniser, the scribe's
 * notes and answers, the screenshots, and the pack. The page can load again
 * (a link to another page of it), and the panel with it: the session is kept
 * in this tab (`save`, `restore`) and carries on.
 */

/**
 * Whether a live review can open here. A review is served from a port on Wheelhouse's own computer's loopback,
 * which a page that came through Wheelhouse Cloud or a hosted dev environment cannot reach; there
 * a preview opens as it always did, at the address the relay or the environment gives it.
 */
export const liveReviewOn = (): boolean => !addressRewrites.remote && !addressRewrites.hosted;

/**
 * Where a task's preview opens for a live review: the page itself, through the
 * recording proxy, with the review's panel leading back to this page.
 */
export const liveReviewHref = (
	taskId: string,
	back = location.pathname + location.search
): string => `/tasks/${encodeURIComponent(taskId)}/live?back=${encodeURIComponent(back)}`;

/**
 * The live reviews this tab opened, each with the page it was opened from.
 * Kept in memory only: a tab `window.open` makes gets a copy of this one's
 * session storage, and the review's panel must not act on it.
 */
const opened = $state<{ list: { taskId: string; at: number; from: string }[] }>({ list: [] });
/** A review opened here is forgotten after this long without a result. */
const OPENED_MS = 6 * 60 * 60_000;

/** A live review of `taskId` opened from this tab, on the page it is on now. */
export function reviewOpened(taskId: string, from = location.pathname, now = Date.now()): void {
	opened.list = [
		...opened.list.filter((r) => r.taskId !== taskId && now - r.at < OPENED_MS),
		{ taskId, at: now, from }
	];
}

/**
 * Whether this tab goes to the chat now: a review it opened has sent its
 * result to Firstmate (whose card the chat shows) and the tab is still on the
 * page the review was opened from. A review whose result is in is forgotten,
 * whether the tab goes or the captain has moved on.
 */
export function reviewReturn(
	messages: Parameters<typeof reviewResultIn>[2],
	here: string,
	now = Date.now()
): boolean {
	if (!opened.list.length) return false;
	// A little slack for the server's clock, which stamps the message.
	const done = opened.list.filter((r) => reviewResultIn(r.taskId, r.at - 30_000, messages));
	const stale = opened.list.filter((r) => now - r.at >= OPENED_MS);
	if (!done.length && !stale.length) return false;
	opened.list = opened.list.filter((r) => !done.includes(r) && !stale.includes(r));
	return done.some((r) => r.from === here);
}

/** What the recorder in the page sends (see server/livereview/recorder.js). */
interface FrameMessage {
	__wh: 1;
	rect?: { x: number; y: number; w: number; h: number };
	on?: boolean;
	n?: number;
	type: string;
	url?: string;
	title?: string;
	el?: PagePart | null;
	at?: { x: number; y: number };
	vw?: number;
	vh?: number;
	value?: string | null;
	length?: number;
	how?: string;
	pct?: number;
	kind?: string;
	message?: string;
	key?: string;
	down?: boolean;
	id?: string;
	image?: string | null;
	text?: string;
	mode?: string;
	said?: string;
}

export interface Shot {
	id: string;
	t: number;
	image: string | null;
	vw: number;
	vh: number;
	el: PagePart | null;
	/** Where a click landed, marked when the part clicked has gone by the time of the shot. */
	point: { x: number; y: number; vw: number } | null;
	pending: boolean;
}

export interface ConvoItem extends Turn {
	t: number;
	/** The remark (for the captain's words), or the remark answered (for the scribe's). */
	uid: string;
	error?: boolean;
}

export interface PackPoint extends PackIssue {
	key: string;
	include: boolean;
	el: PagePart | null;
	shotId: string | null;
	page: string;
	t: number;
}

export interface PackView {
	summary: string;
	points: PackPoint[];
	openQuestions: string[];
	errors: string[];
	duration: number;
	from: 'notes' | 'scribe';
	tidying: boolean;
	better: Pack | null;
	tidyFailed: string | null;
	edited: boolean;
	sending: boolean;
	sent: { dir: string } | null;
	error: string | null;
}

interface Hearing {
	t0: number;
	t1: number;
	finals: string;
	interim: string;
	hover: (PagePart & { t: number }) | null;
	shotId: string | null;
	pointShot: string | null;
	done?: boolean;
	dropped?: boolean;
}

interface Recogniser {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	onresult:
		| ((e: {
				resultIndex: number;
				results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
		  }) => void)
		| null;
	onerror: ((e: { error: string }) => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
	abort(): void;
}

const TAP_MS = 260;
const DOUBLE_TAP_MS = 450;

/** The browser's speech recogniser, when it has one. */
function recogniser(): (new () => Recogniser) | null {
	const w = globalThis as unknown as Record<string, unknown>;
	return ((w.SpeechRecognition ?? w.webkitSpeechRecognition) as new () => Recogniser) ?? null;
}

const pathOf = (u: string | undefined) => {
	const x = URL.parse(u ?? '');
	return x ? x.pathname + x.hash || '/' : u || '/';
};

export class LiveReviewSession {
	readonly taskId: string;
	readonly title: string;
	readonly token: string;

	/** The preview's own address (the captain uses the recorded copy of it). */
	previewUrl = '';
	/**
	 * A fleet member's review of the captain's preview, relayed (lib/fleetreview.ts): the
	 * review, who asked (`to`) and who is reviewing, in which fleet, and whether the scribe is
	 * on. Approve and the pack go to the captain through the review's submit route, never to
	 * Firstmate; everything else is the same.
	 */
	fleet: { review: string; to: string; me: string; fleet: string; scribe: boolean } | null = null;
	problem = $state<string | null>(null);
	on = $state(false);
	paused = $state(false);
	started = 0;
	now = $state(0);

	mode = $state<'talk' | 'notes'>('talk');
	/** What the captain's comment box sends (here and on the page): a note, or a question to ask. */
	sendAs = $state<'note' | 'ask'>('note');
	speak = $state(true);
	mask = $state(true);
	shootClicks = $state(true);

	events = $state<ReviewEvent[]>([]);
	remarks = $state<Remark[]>([]);
	notes = $state<Note[]>([]);
	convo = $state<ConvoItem[]>([]);
	shots = $state.raw<Record<string, Shot>>({});
	fresh = $state<string[]>([]);
	heard = $state('');
	page = $state('/');

	talking = $state(false);
	locked = $state(false);
	hearing = $state<{ finals: string; interim: string } | null>(null);
	scribeSays = $state<string | null>(null);
	notesBusy = $state(false);
	replyBusy = $state(false);
	speaking = $state(false);
	notice = $state<string | null>(null);

	pack = $state<PackView | null>(null);
	/** Marking areas of the page (the page dims and takes no input meanwhile). */
	marking = $state(false);
	/** Waiting for the captain to pick the part of the page a comment is about. */
	picking = $state(false);
	/** The part picked, for the next remark: a note, a question, or what is said. */
	picked = $state<{ el: PagePart; shotId: string } | null>(null);
	/** The captain approved the preview: how the approval went to Firstmate. */
	approved = $state<{ how: 'answer' | 'message'; at: number } | null>(null);
	approving = $state(false);

	readonly canHear = recogniser() !== null;

	private peer: Window | null = null;
	private origin = '';
	private hover: (PagePart & { t: number }) | null = null;
	private pageText: { url: string; title: string; text: string; at: number } | null = null;
	private ev = 0;
	private ut = 0;
	private sh = 0;
	private lastShotAt = 0;
	private rec: Recogniser | null = null;
	private cur: Hearing | null = null;
	private pressAt = 0;
	private lastTap = 0;
	private chord = false;
	private quietEnd = false;
	private notesAgain = false;
	private replyNext: Remark | null = null;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a private cache, never drawn
	private outlinedCache = new Map<string, Promise<string | null>>();
	private clock: ReturnType<typeof setInterval> | null = null;
	/** The scribe's voice from the provider chosen in Settings → Voice, while it plays. */
	private player: HTMLAudioElement | null = null;
	private sayGen = 0;

	constructor(task: { id: string; title: string }, token: string) {
		this.taskId = task.id;
		this.title = task.title;
		this.token = token;
	}

	private async call<T>(
		body: object
	): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
		try {
			const r = await fetch(`/api/tasks/${encodeURIComponent(this.taskId)}/livereview`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: this.token },
				body: JSON.stringify(body)
			});
			const data = (await r.json().catch(() => null)) as (T & { message?: string }) | null;
			if (!r.ok || !data)
				return { ok: false, error: data?.message ?? `Wheelhouse answered ${r.status}.` };
			return { ok: true, value: data };
		} catch {
			return { ok: false, error: 'Could not reach the Wheelhouse server.' };
		}
	}

	/** The page under review (its window and origin), and the preview's own address. */
	connect(peer: Window | null, origin: string, previewUrl: string) {
		this.peer = peer;
		this.origin = origin;
		this.previewUrl = previewUrl;
	}

	private toFrame(msg: Record<string, unknown>) {
		if (this.origin) this.peer?.postMessage({ __wh: 1, ...msg }, this.origin);
	}

	get elapsed() {
		return this.on ? this.now - this.started : 0;
	}
	private t() {
		return this.started ? Date.now() - this.started : 0;
	}

	/** Whether there is anything to end: a recording, or comments. */
	get canDone() {
		return !this.pack && (this.on || this.remarks.length > 0);
	}

	/* ------------------------------------------------------- start and stop */

	start() {
		this.on = true;
		this.paused = false;
		this.started = Date.now();
		this.now = this.started;
		this.clock = setInterval(() => (this.now = Date.now()), 1000);
		this.addEvent({ type: 'start', label: `Started on ${this.page}` });
		this.toFrame({ type: 'record', on: true, mask: this.mask });
		this.toFrame({ type: 'gettext' });
	}

	setPaused(paused: boolean) {
		if (!this.on || this.paused === paused) return;
		if (paused) this.stopTalking();
		if (paused && this.marking) this.mark(false);
		this.paused = paused;
		this.toFrame({ type: 'record', on: !paused, mask: this.mask });
		this.addEvent({
			type: 'pause',
			label: paused ? 'Paused the recording' : 'Carried on recording'
		});
	}

	setMask(mask: boolean) {
		this.mask = mask;
		if (this.on) this.toFrame({ type: 'record', on: !this.paused, mask });
	}

	setMode(mode: 'talk' | 'notes') {
		this.mode = mode;
		if (mode === 'notes') this.hush();
	}

	/** Stop everything: the mic, the voice, the recorder and the clock. */
	close() {
		this.stopTalking(true);
		if (this.marking) this.mark(false);
		this.hush();
		this.toFrame({ type: 'record', on: false });
		this.on = false;
		if (this.clock) clearInterval(this.clock);
	}

	private stopTalking(drop = false) {
		if (this.locked) {
			this.quietEnd = true;
			this.locked = false;
		}
		if (this.talking) this.release(drop);
	}

	/* --------------------------------------------- what the recorder reports */

	private addEvent(e: Omit<ReviewEvent, 'id' | 't' | 'page'> & { page?: string }): ReviewEvent {
		const ev: ReviewEvent = { id: `e${++this.ev}`, t: this.t(), page: this.page, ...e };
		this.events.push(ev);
		return this.events[this.events.length - 1];
	}

	/** A message from the window, when it is the recorded preview's. */
	receive(e: MessageEvent) {
		if (!this.peer || e.source !== this.peer || e.origin !== this.origin) return;
		const m = e.data as FrameMessage;
		if (!m || m.__wh !== 1) return;
		if (m.type === 'hello') {
			const moved = this.on && pathOf(m.url) !== this.page;
			this.page = pathOf(m.url);
			if (this.on) {
				this.toFrame({ type: 'record', on: !this.paused, mask: this.mask });
				if (moved && !this.paused) this.addEvent({ type: 'nav', label: `Opened ${this.page}` });
			}
			return;
		}
		if (m.type === 'key') return this.frameKey(m);
		if (m.type === 'marking') {
			this.marking = !!m.on;
			return;
		}
		if (m.type === 'picked') {
			this.picking = false;
			const el = m.el ?? null;
			if (!this.started) this.started = Date.now();
			this.picked = el ? { el, shotId: this.shoot(el.selector, el.text) } : null;
			return;
		}
		if (m.type === 'mode') {
			this.sendAs = m.mode === 'ask' ? 'ask' : 'note';
			return;
		}
		if (m.type === 'inline') {
			this.inline(m.el ?? null, m.said ?? '', m.mode === 'ask' ? 'ask' : 'note');
			return;
		}
		if (m.type === 'text') {
			this.pageText = {
				url: m.url ?? '',
				title: m.title ?? '',
				text: m.text ?? '',
				at: Date.now()
			};
			return;
		}
		if (m.type === 'shot' && m.id) {
			const s = this.shots[m.id];
			if (!s) return;
			this.shots = {
				...this.shots,
				[m.id]: {
					...s,
					image: m.image ?? null,
					vw: m.vw ?? 0,
					vh: m.vh ?? 0,
					el: m.el ?? s.el,
					pending: false
				}
			};
			return;
		}
		if (!this.on || this.paused) return;
		if (m.url) this.page = pathOf(m.url);
		switch (m.type) {
			case 'click': {
				const ev = this.addEvent({
					type: 'click',
					label: `Clicked ${m.el?.label ?? 'a spot on the page'}`,
					el: m.el ?? null
				});
				if (this.shootClicks && Date.now() - this.lastShotAt > 900) {
					this.lastShotAt = Date.now();
					// After the page has reacted to the click.
					setTimeout(() => {
						ev.shotId = this.shoot(
							m.el?.selector ?? null,
							m.el?.text ?? null,
							m.at ? { ...m.at, vw: m.vw ?? 0 } : null
						);
					}, 350);
				}
				break;
			}
			case 'input':
				this.addEvent({
					type: 'input',
					label: `Typed ${m.value ? `“${m.value}”` : `${m.length ?? 0} characters`} in ${m.el?.label ?? 'a box'}`,
					el: m.el ?? null
				});
				break;
			case 'choose':
				this.addEvent({
					type: 'choose',
					label: `Set ${m.el?.label ?? 'a choice'} to ${m.value}`,
					el: m.el ?? null
				});
				break;
			case 'nav':
				this.addEvent({ type: 'nav', label: `Went to ${pathOf(m.url)}` });
				this.toFrame({ type: 'gettext' });
				break;
			case 'scroll': {
				const last = this.events[this.events.length - 1];
				if (last?.type === 'scroll' && this.t() - last.t < 4000) {
					last.label = `Scrolled to ${m.pct}%`;
					last.t = this.t();
				} else this.addEvent({ type: 'scroll', label: `Scrolled to ${m.pct}%` });
				break;
			}
			case 'area': {
				// An area the captain marked: outlined on its screenshot, and what they say links to it.
				if (!m.rect) break;
				const el: PagePart = {
					label: m.n ? `marked area ${m.n}` : 'the area you marked',
					text: '',
					tag: 'area',
					selector: '',
					rect: m.rect
				};
				const ev = this.addEvent({
					type: 'mark',
					label: `Marked ${el.label} on ${this.page}`,
					el
				});
				ev.shotId = this.shoot(null, null, null, el);
				break;
			}
			case 'hover':
				this.hover = m.el ? { ...m.el, t: this.t() } : null;
				break;
			case 'error':
				this.addEvent({
					type: 'error',
					label:
						m.kind === 'network'
							? `Request failed: ${m.message}`
							: `${m.kind === 'console' ? 'Console error' : 'Error'}: ${m.message}`
				});
				break;
		}
	}

	/** Take a screenshot of what is in view, finding the part again (only if it still says the same). */
	private shoot(
		selector: string | null,
		text: string | null,
		point: Shot['point'] = null,
		el: PagePart | null = null
	): string {
		const id = `s${++this.sh}`;
		this.shots = {
			...this.shots,
			[id]: { id, t: this.t(), image: null, vw: 0, vh: 0, el, point, pending: true }
		};
		this.toFrame({ type: 'shoot', id, selector, text });
		setTimeout(() => {
			const s = this.shots[id];
			if (s?.pending) this.shots = { ...this.shots, [id]: { ...s, pending: false } };
		}, 8000);
		return id;
	}

	/** A screenshot with the part it is about outlined and the rest dimmed; or where the click landed. */
	outlined(shotId: string | null): Promise<string | null> {
		const s = shotId ? this.shots[shotId] : null;
		if (!s?.image) return Promise.resolve(null);
		const key = `${s.id}:${s.image.length}`;
		const known = this.outlinedCache.get(key);
		if (known) return known;
		const made = new Promise<string | null>((resolve) => {
			const img = new Image();
			img.onload = () => {
				const c = document.createElement('canvas');
				c.width = img.width;
				c.height = img.height;
				const g = c.getContext('2d');
				if (!g) return resolve(s.image);
				g.drawImage(img, 0, 0);
				const k = img.width / (s.vw || img.width);
				const r = s.el?.rect;
				if (r && r.w > 0) {
					const pad = 6 * k;
					const [x, y, w, h] = [r.x * k - pad, r.y * k - pad, r.w * k + pad * 2, r.h * k + pad * 2];
					g.fillStyle = 'rgba(11,17,24,.38)';
					g.beginPath();
					g.rect(0, 0, c.width, c.height);
					g.roundRect(x, y, w, h, 6 * k);
					g.fill('evenodd');
					g.strokeStyle = '#e8b04a';
					g.lineWidth = Math.max(3, 3 * k);
					g.beginPath();
					g.roundRect(x, y, w, h, 6 * k);
					g.stroke();
				} else if (s.point) {
					const pk = img.width / (s.point.vw || s.vw || img.width);
					g.strokeStyle = '#e8b04a';
					g.lineWidth = Math.max(3, 3 * pk);
					g.beginPath();
					g.arc(s.point.x * pk, s.point.y * pk, 16 * pk, 0, Math.PI * 2);
					g.stroke();
				}
				resolve(c.toDataURL('image/jpeg', 0.85));
			};
			img.onerror = () => resolve(null);
			img.src = s.image!;
		});
		this.outlinedCache.set(key, made);
		return made;
	}

	/* --------------------------------------------------------- push to talk */

	private newHearing(): Hearing {
		const hover = this.hover && this.t() - this.hover.t < 20000 ? { ...this.hover } : null;
		return {
			t0: this.t(),
			t1: 0,
			finals: '',
			interim: '',
			hover,
			shotId: this.shoot(hover?.selector ?? null, hover?.text ?? null),
			pointShot: null
		};
	}

	press() {
		if (!this.on || this.paused || this.talking) return;
		this.talking = true;
		this.pressAt = Date.now();
		this.chord = false;
		this.hush();
		this.toFrame({ type: 'gettext' });
		this.toFrame({ type: 'talking', on: true });
		this.cur = this.newHearing();
		this.hearing = { finals: '', interim: '' };
		this.listen(this.cur);
	}

	/** Held long enough to count as talking, for the on-screen button (not a tap). */
	pressHeld() {
		this.press();
		this.pressAt = Date.now() - 1000;
	}

	private listen(first: Hearing) {
		const SR = recogniser();
		if (!SR) return;
		const rec = new SR();
		rec.lang = navigator.language || 'en-GB';
		rec.continuous = true;
		rec.interimResults = true;
		this.rec = rec;
		let u = first;
		rec.onresult = (e) => {
			let interim = '';
			for (let i = e.resultIndex; i < e.results.length; i++) {
				const r = e.results[i];
				if (r.isFinal) {
					u.finals += (u.finals ? ' ' : '') + r[0].transcript.trim();
					// Hands-free: each settled sentence is a remark of its own.
					if (this.locked && this.rec === rec) {
						u.interim = '';
						u.t1 = this.t();
						this.finish(u);
						u = this.newHearing();
						this.cur = u;
					}
				} else interim += r[0].transcript;
			}
			u.interim = interim;
			// “This” or “here”: what the pointer is on now is what they mean; catch it.
			if (
				!u.pointShot &&
				this.hover &&
				/\b(this|here|that one|these)\b/i.test(`${u.finals} ${interim}`)
			) {
				u.hover = { ...this.hover };
				u.pointShot = this.shoot(this.hover.selector, this.hover.text);
			}
			if (this.talking && this.cur === u) this.hearing = { finals: u.finals, interim: u.interim };
		};
		rec.onerror = (e) => {
			if (e.error === 'not-allowed' || e.error === 'service-not-allowed')
				this.notice = 'The microphone is blocked for this page. Type to the scribe instead.';
			else if (e.error === 'network')
				this.notice =
					'The browser’s speech service could not be reached. Type to the scribe instead.';
		};
		rec.onend = () => {
			if (this.talking && this.locked && this.rec === rec) {
				try {
					rec.start();
				} catch {
					// already started again
				}
				return;
			}
			if (this.rec === rec) this.rec = null;
			this.finish(u);
		};
		try {
			rec.start();
		} catch {
			this.notice = 'The browser would not start listening. Type to the scribe instead.';
		}
	}

	release(drop = false) {
		if (!this.talking || !this.cur) return;
		this.talking = false;
		this.hearing = null;
		this.toFrame({ type: 'talking', on: false });
		const rec = this.rec;
		const u = this.cur;
		this.rec = null;
		u.t1 = this.t();
		const stop = (how: 'stop' | 'abort') => {
			try {
				rec?.[how]();
			} catch {
				// not listening
			}
		};
		const held = Date.now() - this.pressAt;
		if (drop || this.chord) {
			u.dropped = true;
			stop('abort');
			return;
		}
		if (!this.locked && held < TAP_MS && !u.finals && !u.interim) {
			// A tap, not a hold: two taps in a row keep the mic on.
			u.dropped = true;
			stop('abort');
			if (Date.now() - this.lastTap < DOUBLE_TAP_MS) {
				this.lastTap = 0;
				this.setLocked(true);
			} else this.lastTap = Date.now();
			return;
		}
		// The last words settle after the mic stops; the remark finishes when they have, or soon after.
		if (rec) {
			stop('stop');
			setTimeout(() => this.finish(u), 2500);
		} else this.finish(u);
	}

	setLocked(on: boolean) {
		this.locked = on;
		if (on && !this.talking) this.pressHeld();
		else if (!on && this.talking) {
			this.quietEnd = true;
			this.release();
		}
	}

	/**
	 * The talk key, from the panel or forwarded by the recorder: Space, held for
	 * 2 seconds (so it counts as talking at once, never as a tap).
	 */
	keyDown() {
		if (!this.on) return;
		if (this.locked) return this.setLocked(false);
		this.pressHeld();
	}
	keyUp() {
		if (this.on && !this.locked) this.release();
	}
	/** Another key while the talk key is held: it was a shortcut, not talking. */
	chorded() {
		if (this.talking && !this.locked) {
			this.chord = true;
			this.release();
		}
	}
	private frameKey(m: FrameMessage) {
		if (m.key === 'talk') {
			if (m.down) this.keyDown();
			else this.keyUp();
		} else if (m.key === 'chord') this.chorded();
		else if (m.key === 'mark') this.mark();
		else if (m.key === 'pick') this.pick(!this.picking);
	}

	private finish(u: Hearing) {
		if (u.done || u.dropped) return;
		u.done = true;
		const text = `${u.finals} ${u.interim}`.replace(/\s+/g, ' ').trim();
		const quiet = this.quietEnd;
		this.quietEnd = false;
		if (!text) {
			if (!quiet && !this.locked)
				this.notice = 'Didn’t catch anything. Keep talking a little longer before you let go.';
			return;
		}
		this.addRemark(text, u.t0, u.t1 || this.t(), u.hover, u.pointShot ?? u.shotId);
	}

	/** Mark areas of the page: the page dims, takes no input, and each drag marks one. */
	mark(on = !this.marking) {
		if (on && (!this.on || this.paused)) return;
		this.marking = on;
		this.toFrame({ type: 'mark', on });
	}

	/** Pick a part of the page for a comment (the page outlines what is under the pointer). */
	pick(on = true) {
		this.picking = on;
		this.toFrame({ type: 'pick', on });
	}

	/**
	 * A comment: a remark about the part picked (or the page as a whole), at
	 * any time, recording or not. The scribe files it with the rest; Done turns
	 * it into a point of the pack.
	 */
	comment(text: string) {
		const words = text.trim();
		if (!words) return;
		if (!this.started) this.started = Date.now();
		const t = this.t();
		const picked = this.picked;
		const u: Remark = {
			id: `u${++this.ut}`,
			t0: t,
			t1: t + 600,
			text: words,
			page: this.page,
			anchor: null,
			pointing: picked?.el ?? null,
			shotId: picked?.shotId ?? this.shoot(null, null)
		};
		this.remarks.push(u);
		this.convo.push({ who: 'captain', text: words, t, uid: u.id });
		this.picked = null;
		this.toFrame({ type: 'clear' });
		if (this.on) void this.askNotes();
	}

	/**
	 * A comment written on the page itself, in the bar beside the words selected
	 * (or the part Alt-clicked) there: a note, or a question for the scribe
	 * (which starts the live discussion it needs to answer). A part picked for
	 * the panel's box stays for it.
	 */
	inline(el: PagePart | null, text: string, how: 'note' | 'ask') {
		const words = text.trim();
		if (!words || this.pack) return;
		if (how === 'ask' && this.paused) {
			this.notice = 'Paused: carry on to ask the scribe.';
			return;
		}
		const kept = this.picked;
		if (!this.started) this.started = Date.now();
		this.picked = el ? { el, shotId: this.shoot(el.selector, el.text) } : null;
		if (how === 'note') this.comment(words);
		else {
			if (!this.on) this.start();
			this.type(words);
		}
		this.picked = kept;
	}

	/** The captain's words of a remark, changed after it was made; the scribe's notes follow. */
	edit(uid: string, text: string) {
		const words = text.trim();
		const u = this.remarks.find((r) => r.id === uid);
		if (!words || !u || this.pack || u.text === words) return;
		u.text = words;
		for (const c of this.convo) if (c.uid === uid && c.who === 'captain') c.text = words;
		if (this.on) void this.askNotes();
	}

	/* --------------------------------------------- kept across page loads */

	/** The session as it stands, to carry on with after the page loads again. */
	save(): string {
		const keep = (images: boolean) =>
			JSON.stringify({
				v: 1,
				on: this.on,
				paused: this.paused,
				started: this.started,
				mode: this.mode,
				speak: this.speak,
				mask: this.mask,
				shootClicks: this.shootClicks,
				page: this.page,
				events: this.events,
				remarks: this.remarks,
				notes: this.notes,
				convo: this.convo,
				shots: images
					? this.shots
					: Object.fromEntries(
							Object.entries(this.shots).map(([k, v]) => [k, { ...v, image: null }])
						),
				pack: this.pack,
				picked: this.picked,
				approved: this.approved,
				counts: [this.ev, this.ut, this.sh]
			});
		const whole = keep(true);
		// Screenshots are the bulk; past what a tab keeps, the session goes without them.
		return whole.length < 4_000_000 ? whole : keep(false);
	}

	/** Carry on with a session `save` kept. */
	restore(raw: string | null) {
		let d: Record<string, unknown> | null = null;
		try {
			d = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
		} catch {
			d = null;
		}
		if (!d || d.v !== 1) return;
		this.paused = !!d.paused;
		this.started = Number(d.started) || 0;
		this.mode = d.mode === 'notes' ? 'notes' : 'talk';
		this.speak = d.speak !== false;
		this.mask = d.mask !== false;
		this.shootClicks = d.shootClicks !== false;
		this.page = typeof d.page === 'string' ? d.page : '/';
		this.events = (d.events as ReviewEvent[]) ?? [];
		this.remarks = (d.remarks as Remark[]) ?? [];
		this.notes = (d.notes as Note[]) ?? [];
		this.convo = (d.convo as ConvoItem[]) ?? [];
		this.shots = (d.shots as Record<string, Shot>) ?? {};
		this.pack = (d.pack as PackView | null) ?? null;
		if (this.pack) this.pack.sending = false;
		this.picked = (d.picked as { el: PagePart; shotId: string } | null) ?? null;
		this.approved = (d.approved as LiveReviewSession['approved']) ?? null;
		const [ev, ut, sh] = (d.counts as number[]) ?? [0, 0, 0];
		[this.ev, this.ut, this.sh] = [ev || 0, ut || 0, sh || 0];
		if (d.on) {
			this.on = true;
			this.now = Date.now();
			this.clock = setInterval(() => (this.now = Date.now()), 1000);
		}
	}

	/** A typed remark, the same as a spoken one. */
	type(text: string) {
		const words = text.trim();
		if (!words || !this.on || this.paused) return;
		const t = this.t();
		this.toFrame({ type: 'gettext' });
		const hover = this.hover;
		this.addRemark(
			words,
			t - 1500,
			t,
			hover,
			this.shoot(hover?.selector ?? null, hover?.text ?? null)
		);
	}

	private addRemark(
		text: string,
		t0: number,
		t1: number,
		hover: (PagePart & { t: number }) | null,
		shotId: string | null
	) {
		// A part the captain picked goes with the remark, said or typed, whatever was clicked meanwhile.
		const picked = this.picked;
		this.picked = null;
		const a = picked ? { pointing: picked.el } : aboutWhat(this.events, text, t0, t1, hover);
		const u: Remark = {
			id: `u${++this.ut}`,
			t0,
			t1: Math.max(t1, t0 + 600),
			text,
			page: this.page,
			anchor: 'ev' in a ? a.ev.id : null,
			pointing: 'pointing' in a ? a.pointing : null,
			shotId: picked ? picked.shotId : 'ev' in a && a.ev.shotId ? a.ev.shotId : shotId
		};
		this.remarks.push(u);
		this.convo.push({ who: 'captain', text, t: t0, uid: u.id });
		this.toFrame({ type: 'clear' });
		this.heard = '';
		void this.askNotes();
		if (this.mode === 'talk') void this.askReply(u);
	}

	/** What the remark or event `id` is about, in words, and with which screenshot. */
	about(n: Note): {
		el: PagePart | null;
		shotId: string | null;
		page: string;
		t: number;
		clicked: boolean;
	} {
		const u = this.remarks.find((r) => n.utterances.includes(r.id));
		const ev = this.events.find((e) => e.id === (n.anchor || u?.anchor));
		return {
			el: ev?.el ?? u?.pointing ?? null,
			shotId: ev?.shotId ?? u?.shotId ?? null,
			page: ev?.page ?? u?.page ?? '',
			t: u?.t0 ?? ev?.t ?? 0,
			clicked: !!ev
		};
	}

	/** Point the page at a part again (a note clicked). */
	highlight(selector: string | null | undefined) {
		if (selector) this.toFrame({ type: 'highlight', selector });
	}

	/* ------------------------------------------------------------- the scribe */

	private async askNotes() {
		if (this.notesBusy) {
			this.notesAgain = true;
			return;
		}
		this.notesBusy = true;
		this.notesAgain = false;
		const r = await this.call<{ notes: Note[]; heard: string }>({
			action: 'notes',
			timeline: timelineLines(this.events, this.remarks),
			notes: this.notes
		});
		this.notesBusy = false;
		if (!this.on) return;
		if (r.ok) {
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local lookup
			const before = new Map(this.notes.map((n) => [n.id, n.text]));
			this.notes = r.value.notes;
			this.fresh = r.value.notes.filter((n) => before.get(n.id) !== n.text).map((n) => n.id);
			this.heard = r.value.heard;
		} else
			this.notice = `The scribe could not take notes just then (${r.error}). It will try again with your next remark.`;
		if (this.notesAgain) void this.askNotes();
	}

	private async askReply(u: Remark) {
		if (this.replyBusy) {
			this.replyNext = u;
			return;
		}
		this.replyBusy = true;
		// The page's text was asked for when the captain began talking; give it a moment to arrive.
		for (let i = 0; i < 6 && !(this.pageText && Date.now() - this.pageText.at < 15000); i++)
			await new Promise((r) => setTimeout(r, 100));
		const r = await this.call<{ reply: string }>({
			action: 'reply',
			said: u.text,
			page: this.pageText,
			timeline: timelineLines(this.events, this.remarks),
			notes: this.notes.map((n) => n.text),
			convo: this.convo
				.filter((c) => c.uid !== u.id || c.who === 'scribe')
				.map(({ who, text }) => ({ who, text }))
		});
		this.replyBusy = false;
		if (!this.on) return;
		const next = this.replyNext;
		this.replyNext = null;
		// A newer remark is waiting: answer that instead of this one.
		if (next) return void this.askReply(next);
		if (r.ok && r.value.reply) {
			this.convo.push({ who: 'scribe', text: r.value.reply, t: this.t(), uid: u.id });
			this.say(r.value.reply);
		} else if (!r.ok) {
			this.convo.push({
				who: 'scribe',
				text: `I couldn’t answer just then (${r.error}) but I noted what you said.`,
				t: this.t(),
				uid: u.id,
				error: true
			});
		}
	}

	/**
	 * Say it: as a caption over the page, and out loud unless that is switched
	 * off, in the voice chosen in Settings → Voice (the provider's, its key
	 * read from the vault by the server, as Live mode speaks), else the
	 * browser's own.
	 */
	private say(text: string) {
		this.scribeSays = text;
		this.stopVoice();
		const synth = globalThis.speechSynthesis;
		if (!this.speak) {
			setTimeout(
				() => {
					if (this.scribeSays === text) this.scribeSays = null;
				},
				Math.max(4000, text.split(' ').length * 380)
			);
			return;
		}
		const gen = this.sayGen;
		const spoken = () => {
			this.speaking = false;
			setTimeout(() => {
				if (!this.speaking && this.scribeSays === text) this.scribeSays = null;
			}, 1200);
		};
		const browser = () => {
			if (gen !== this.sayGen) return;
			if (!synth) return spoken();
			const ut = new SpeechSynthesisUtterance(text);
			const voices = synth.getVoices().filter((v) => /^en/i.test(v.lang));
			ut.voice =
				voices.find((v) =>
					/Google UK English Female|Daniel|Serena|Kate|Samantha|Google US English/.test(v.name)
				) ??
				voices[0] ??
				null;
			ut.rate = 1.04;
			ut.onstart = () => (this.speaking = true);
			ut.onend = ut.onerror = spoken;
			synth.speak(ut);
		};
		void this.voiced(text).then((blob) => {
			if (gen !== this.sayGen) return;
			if (!blob) return browser();
			const a = new Audio(URL.createObjectURL(blob));
			this.player = a;
			a.onplaying = () => (this.speaking = true);
			a.onended = () => {
				URL.revokeObjectURL(a.src);
				if (this.player === a) this.player = null;
				spoken();
			};
			a.onerror = () => {
				if (this.player === a) this.player = null;
				browser();
			};
			a.play().catch(() => {
				if (this.player === a) this.player = null;
				browser();
			});
		});
	}

	/** The sentence in the provider's voice; null when there is none to use (the server says 204). */
	private async voiced(text: string): Promise<Blob | null> {
		try {
			const r = await fetch('/api/voice/speak', {
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: this.token },
				body: JSON.stringify({ text: text.slice(0, 1200), speed: 1 })
			});
			return r.status === 200 ? await r.blob() : null;
		} catch {
			return null;
		}
	}

	private stopVoice() {
		this.sayGen++;
		this.player?.pause();
		this.player = null;
		globalThis.speechSynthesis?.cancel();
	}

	/** Stop the scribe talking (the captain talks over it). */
	hush() {
		this.stopVoice();
		this.speaking = false;
		this.scribeSays = null;
	}

	/* ------------------------------------------------------------ the verdict */

	/**
	 * Approve: the captain's go for this task. An open sign-off or merge
	 * question for it is answered Approve, as on the Decisions page; with none
	 * open, Firstmate gets the approval as a message for the task. Either way
	 * it goes through Firstmate, never to a worker directly. `note` and the
	 * comments taken go with it, as notes that do not hold it up.
	 */
	async approve(note: string): Promise<boolean> {
		if (this.approving || this.approved) return false;
		this.approving = true;
		const notes = [...this.remarks.map((u) => u.text), note.trim()].filter(Boolean);
		if (this.fleet) {
			const r = await this.submit({ verdict: 'approve', notes, stats: this.submitStats(0) });
			this.approving = false;
			if (!r.ok) {
				this.notice = `The approval did not go: ${r.error}`;
				return false;
			}
			this.approved = { how: 'message', at: Date.now() };
			return true;
		}
		const card = await this.openQuestion();
		let how: 'answer' | 'message' = 'message';
		let error: string | null = null;
		if (card) {
			how = 'answer';
			try {
				const r = await fetch('/api/inbox', {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						'idempotency-key': `${REVIEW_ANSWER_ID}${crypto.randomUUID()}`,
						[SESSION_HEADER]: this.token
					},
					body: JSON.stringify({
						cardId: card.id,
						choice: 'approve',
						note: notes.length ? `From the live review: ${notes.join(' · ')}` : null
					})
				});
				const body = (await r.json().catch(() => null)) as {
					message?: { delivery?: string; deliveryDetail?: string | null } | string;
				} | null;
				if (!r.ok)
					error =
						(typeof body?.message === 'string' ? body.message : null) ??
						`Wheelhouse answered ${r.status}.`;
				else if (typeof body?.message === 'object' && body.message.delivery === 'failed')
					error = body.message.deliveryDetail ?? 'Firstmate did not take the approval.';
			} catch {
				error = 'Could not reach the Wheelhouse server.';
			}
		} else {
			const sent = await sendToInbox(
				approvalMessage({ id: this.taskId, title: this.title }, this.previewUrl, notes),
				this.token,
				this.taskId
			);
			if (!sent.ok) error = sent.error;
		}
		this.approving = false;
		if (error) {
			this.notice = `The approval did not go: ${error}`;
			return false;
		}
		this.approved = { how, at: Date.now() };
		return true;
	}

	/** The open question for this task that an approval answers: its merge call, else its sign-off. */
	private async openQuestion(): Promise<InboxCard | null> {
		try {
			const r = await fetch('/api/inbox');
			if (!r.ok) return null;
			const view = (await r.json()) as InboxView;
			if (!view.canAnswer) return null;
			const mine = view.cards.filter((c) => c.taskId === this.taskId && !c.secondMate);
			return mine.find((c) => c.kind === 'merge') ?? mine.find((c) => c.kind === 'preview') ?? null;
		} catch {
			return null;
		}
	}

	/* --------------------------------------------------------------- the pack */

	private point(issue: PackIssue, i: number): PackPoint {
		const n = this.notes.find((x) => issue.notes.includes(x.id));
		const a = n ? this.about(n) : null;
		const ev = this.events.find((e) => e.id === issue.anchor);
		return {
			...issue,
			key: `p${i}`,
			include: true,
			el: ev?.el ?? a?.el ?? null,
			shotId: ev?.shotId ?? a?.shotId ?? null,
			page: ev?.page ?? a?.page ?? '',
			t: a?.t ?? ev?.t ?? 0
		};
	}

	private view(p: Pack, from: PackView['from'], duration: number): PackView {
		const order = { must: 0, should: 1, could: 2, none: 3 };
		return {
			summary: p.summary,
			points: p.issues
				.map((x, i) => this.point(x, i))
				.sort((a, b) => order[a.severity] - order[b.severity]),
			openQuestions: p.openQuestions,
			errors: [
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local list
				...new Set(
					this.events
						.filter((e) => e.type === 'error')
						.map((e) => `${mmss(e.t)} on ${e.page}: ${e.label}`)
				)
			],
			duration,
			from,
			tidying: false,
			better: null,
			tidyFailed: null,
			edited: false,
			sending: false,
			sent: null,
			error: null
		};
	}

	/**
	 * End: the pack opens at once from the notes as they stand (with every
	 * remark the scribe has not filed yet, but not the questions it answered),
	 * and the scribe's tidier version replaces it when it arrives, unless the
	 * captain has started editing.
	 */
	async end() {
		this.stopTalking();
		if (this.marking) this.mark(false);
		this.hush();
		this.paused = true;
		this.toFrame({ type: 'record', on: false });
		const duration = this.t();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookups
		const filed = new Set(this.notes.flatMap((n) => n.utterances));
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookups
		const answered = new Set(
			this.convo.filter((c) => c.who === 'scribe' && !c.error).map((c) => c.uid)
		);
		const loose = this.remarks
			.filter((u) => !filed.has(u.id) && !(answered.has(u.id) && askedTheScribe(u.text)))
			.map((u, i) =>
				plainNote(
					`q${i + 1}`,
					u,
					(u.anchor ? this.events.find((e) => e.id === u.anchor)?.el?.label : u.pointing?.label) ??
						null
				)
			);
		const notes = [...this.notes, ...loose];
		this.notes = notes;
		const mine = this.view(
			quickPack(notes, { title: this.title, duration, who: this.fleet?.me }),
			'notes',
			duration
		);
		// With the scribe off for a fleet member, the pack is their notes as they are.
		mine.tidying = this.remarks.length > 0 && (!this.fleet || this.fleet.scribe);
		this.pack = mine;
		if (!mine.tidying) return;
		const r = await this.call<Pack>({
			action: 'pack',
			timeline: timelineLines(this.events, this.remarks),
			notes
		});
		const now = this.pack;
		if (!now || now.sent || now.sending) return;
		now.tidying = false;
		if (r.ok && r.value.issues?.length) {
			if (now.edited) now.better = r.value;
			else this.pack = this.view(r.value, 'scribe', duration);
		} else now.tidyFailed = r.ok ? 'no points' : r.error;
	}

	useBetter() {
		if (this.pack?.better) this.pack = this.view(this.pack.better, 'scribe', this.pack.duration);
	}

	/** Back to the session after a look at the pack. */
	resume() {
		this.pack = null;
		this.setPaused(false);
	}

	stats() {
		return {
			remarks: this.remarks.length,
			clicks: this.events.filter((e) => e.type === 'click').length,
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a count
			pages: new Set(this.events.map((e) => e.page).filter(Boolean)).size,
			shots: Object.values(this.shots).filter((s) => s.image).length
		};
	}

	/** The message as Firstmate will get it (`files`: where the screenshots and session were kept). */
	message(files: { session: string; shots: Record<string, string> } | null): string {
		const p = this.pack;
		if (!p) return '';
		const st = this.stats();
		return packMessage(
			{ id: this.taskId, title: this.title },
			this.previewUrl,
			{ duration: p.duration, ...st },
			{
				summary: p.summary,
				lines: p.points
					.filter((x) => x.include)
					.map((x) => ({
						severity: x.severity,
						title: x.title,
						detail: x.detail,
						where: x.el
							? `${x.el.label}${x.page ? ` on ${x.page}` : ''}`
							: x.page
								? `the page ${x.page}`
								: null,
						quote: x.quote,
						at: mmss(x.t),
						shot: x.shotId
							? files
								? (files.shots[x.shotId] ?? null)
								: `(screenshot ${x.shotId})`
							: null
					})),
				errors: p.errors,
				openQuestions: p.openQuestions
			},
			files?.session ?? null,
			this.fleet ? { name: this.fleet.me, fleet: this.fleet.fleet } : null
		);
	}

	/** A fleet member's verdict, to the captain (`/api/fleet/preview-reviews/<id>/submit`). */
	private async submit(
		body: object
	): Promise<{ ok: true; value: { to: string | null } } | { ok: false; error: string }> {
		try {
			const r = await fetch(`/api/fleet/preview-reviews/${this.fleet!.review}/submit`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: this.token },
				body: JSON.stringify(body)
			});
			const data = (await r.json().catch(() => null)) as {
				to?: string | null;
				message?: string;
			} | null;
			if (!r.ok || !data)
				return {
					ok: false,
					error: data?.message ?? `The captain’s Wheelhouse answered ${r.status}.`
				};
			return { ok: true, value: { to: data.to ?? null } };
		} catch {
			return { ok: false, error: 'Could not reach the captain’s Wheelhouse.' };
		}
	}

	private submitStats(duration: number) {
		const st = this.stats();
		return {
			remarks: st.remarks,
			clicks: st.clicks,
			pages: st.pages,
			duration: duration || this.t()
		};
	}

	/** Keep the session and its outlined screenshots as files, then send the pack to Firstmate. */
	async send(): Promise<boolean> {
		const p = this.pack;
		if (!p || p.sending || p.sent) return false;
		p.sending = true;
		p.error = null;
		const shots: Record<string, string> = {};
		for (const x of p.points.filter((x) => x.include && x.shotId)) {
			const url = await this.outlined(x.shotId);
			if (url) shots[x.shotId!] = url;
		}
		if (this.fleet) return this.sendToAsker(p, shots);
		const saved = await this.call<{ dir: string; session: string; shots: Record<string, string> }>({
			action: 'save',
			session: {
				task: { id: this.taskId, title: this.title },
				preview: this.previewUrl,
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a timestamp
				startedAt: new Date(this.started).toISOString(),
				events: this.events,
				remarks: this.remarks,
				notes: this.notes,
				conversation: this.convo.map(({ who, text, t }) => ({ who, text, at: mmss(t) }))
			},
			shots
		});
		if (!saved.ok) {
			p.sending = false;
			p.error = saved.error;
			return false;
		}
		const sent = await sendToInbox(this.message(saved.value), this.token, this.taskId);
		p.sending = false;
		if (!sent.ok) {
			p.error = sent.error;
			return false;
		}
		p.sent = { dir: saved.value.dir };
		return true;
	}

	/**
	 * Send to the captain: the pack, the session and its screenshots go to their
	 * Wheelhouse, which keeps them and makes the note in this reviewer's name.
	 */
	private async sendToAsker(p: PackView, shots: Record<string, string>): Promise<boolean> {
		const r = await this.submit({
			verdict: 'changes',
			summary: p.summary,
			duration: p.duration,
			lines: p.points
				.filter((x) => x.include)
				.map((x) => ({
					severity: x.severity,
					title: x.title,
					detail: x.detail,
					where: x.el
						? `${x.el.label}${x.page ? ` on ${x.page}` : ''}`
						: x.page
							? `the page ${x.page}`
							: null,
					quote: x.quote,
					at: mmss(x.t),
					shotId: x.shotId && shots[x.shotId] ? x.shotId : null
				})),
			errors: p.errors,
			openQuestions: p.openQuestions,
			stats: this.submitStats(p.duration),
			session: {
				task: { id: this.taskId, title: this.title },
				preview: this.previewUrl,
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a timestamp
				startedAt: new Date(this.started).toISOString(),
				events: this.events,
				remarks: this.remarks,
				notes: this.notes,
				conversation: this.convo.map(({ who, text, t }) => ({ who, text, at: mmss(t) }))
			},
			shots
		});
		p.sending = false;
		if (!r.ok) {
			p.error = r.error;
			return false;
		}
		p.sent = { dir: '' };
		return true;
	}
}
