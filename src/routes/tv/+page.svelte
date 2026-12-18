<script lang="ts">
	import '$lib/components/tv/tv.css';
	import { onMount, setContext, tick } from 'svelte';
	import { page } from '$app/state';
	import type { RemoteView } from '$lib/cloud';
	import { cardHref } from '$lib/inbox';
	import { handoff, previewHref, signOutHref, tv } from '$lib/client/tv.svelte';
	import { TvFocus } from '$lib/client/tvfocus';
	import {
		HOLD_MS,
		IDLE_MS,
		REPLY_MAX,
		hhmm,
		tvKey,
		type TvDecision,
		type TvKey,
		type TvTaskDetail
	} from '$lib/tv';
	import Ambient from '$lib/components/tv/Ambient.svelte';
	import Bridge from '$lib/components/tv/Bridge.svelte';
	import Decisions from '$lib/components/tv/Decisions.svelte';
	import Fleet from '$lib/components/tv/Fleet.svelte';
	import Health from '$lib/components/tv/Health.svelte';
	import Icon from '$lib/components/tv/Icon.svelte';
	import TaskScreen from '$lib/components/tv/TaskScreen.svelte';
	import type { PageData } from './$types';

	/**
	 * Wheelhouse on a TV (lib/tv.ts): a 1920×1080 stage scaled to the screen, driven
	 * with a remote's D-pad (arrow keys, Enter as OK, Escape or Backspace as Back, H
	 * home, M mic, I idle). The Bridge, a task, the decisions, Health and the fleet's
	 * events; approving is a deliberate hold of OK; anything that needs a passkey goes
	 * to the captain's phone; after a minute without a key the ambient screen comes on.
	 */
	let { data }: { data: PageData } = $props();

	type ScreenName = 'bridge' | 'task' | 'decisions' | 'health' | 'fleet';
	type Layer = 'preview' | 'voice' | 'sheet' | 'ambient';
	interface SheetOpt {
		label: string;
		gold?: boolean;
		run: () => void;
	}

	let stage = $state<HTMLElement>();
	let wrap = $state<HTMLElement>();
	let scale = $state(1);
	let offset = $state({ x: 0, y: 0 });
	let screen = $state<ScreenName>('bridge');
	let trail: ScreenName[] = [];
	let layers = $state<Layer[]>([]);
	let railOpen = $state(false);
	let now = $state(Date.now());
	let taskId = $state<string | null>(null);
	let detail = $state<TvTaskDetail | null>(null);
	let toast = $state<{ text: string; bad: boolean } | null>(null);
	let hint = $state(true);
	let sheet = $state<{ title: string; text: string; qr?: string; opts: SheetOpt[] } | null>(null);
	let preview = $state<{ src: string; title: string; y: number; calm: boolean } | null>(null);
	let voice = $state<{
		ctx: string;
		taskId: string | null;
		decline: TvDecision | null;
		phase: 'listening' | 'heard' | 'typing';
		said: string;
	} | null>(null);
	let signOut = $state<string | null>(null);

	const view = $derived(tv.state);
	const remote = $derived((page.data.remote as RemoteView | null | undefined) ?? null);
	const screenOn = $derived(!!(page.data as { screen?: unknown }).screen);
	const task = $derived(view?.tasks.find((t) => t.id === taskId) ?? null);
	const taskDecision = $derived(
		task?.call ? (view?.decisions.find((d) => d.id === task.call) ?? null) : null
	);
	const waiting = $derived(view?.decisions.filter((d) => !d.sent).length ?? 0);

	const focus = new TvFocus(
		() => stage ?? null,
		() => layers,
		() => screen
	);
	setContext('tvfocus', focus);

	/* ------------------------------------------------------------- fit the stage */
	function fit() {
		if (!wrap) return;
		const s = Math.min(wrap.clientWidth / 1920, wrap.clientHeight / 1080);
		scale = s;
		offset = { x: (wrap.clientWidth - 1920 * s) / 2, y: (wrap.clientHeight - 1080 * s) / 2 };
	}

	/* ------------------------------------------------------- screens and layers */
	async function settle(el?: HTMLElement | null) {
		await tick();
		requestAnimationFrame(() => focus.set(el ?? focus.first()));
	}

	function go(s: ScreenName, push = true) {
		if (push && s !== screen) trail.push(screen);
		screen = s;
		railOpen = false;
		if (s !== 'task') trail = trail.filter((h) => h !== 'task');
		setHash();
		void settle();
	}

	async function openTask(id: string) {
		taskId = id;
		detail = null;
		go('task');
		detail = await tv.task(id);
	}

	function setHash() {
		const h = screen === 'task' && taskId ? `task=${encodeURIComponent(taskId)}` : screen;
		if (location.hash.slice(1) !== h)
			window.history.replaceState(window.history.state, '', `#${h}`);
	}

	function open(l: Layer) {
		if (!layers.includes(l)) layers = [...layers, l];
		railOpen = false;
		void settle();
	}
	function close(l: Layer) {
		layers = layers.filter((x) => x !== l);
		if (l === 'voice') stopListening();
		if (l === 'sheet') sheet = null;
		if (l === 'preview') preview = null;
		void settle();
	}

	function back() {
		const top = layers.at(-1);
		if (top) return close(top);
		if (focus.inRail()) {
			railOpen = false;
			return focus.leaveRail();
		}
		if (screen === 'bridge') {
			const cur = stage?.querySelector<HTMLElement>('.rail .ri.cur');
			return focus.set(cur ?? null);
		}
		go(trail.pop() ?? 'bridge', false);
	}

	function home() {
		for (const l of [...layers]) close(l);
		trail = [];
		go('bridge', false);
	}

	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	function say(text: string, bad = false) {
		toast = { text, bad };
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toast = null), 3200);
	}

	function showSheet(title: string, text: string, opts: SheetOpt[], qr?: string) {
		sheet = { title, text, opts, qr };
		open('sheet');
	}

	/* ------------------------------------------------------------- decisions */
	async function approve(cardId: string) {
		const d = view?.decisions.find((x) => x.id === cardId);
		const r = await tv.decide(cardId, 'approve');
		if (r.ok)
			say(
				d?.kind === 'merge' ? 'Approved · Firstmate will merge it' : 'Approved · sent to Firstmate'
			);
		else if (r.phone && d) toPhone(d);
		else say(r.message, true);
	}

	function decline(d: TvDecision) {
		showSheet(
			'Decline this?',
			'Firstmate will stop and ask what you want instead. Add a reason, or decline without one.',
			[
				{
					label: 'Decline with a note',
					gold: true,
					run: () => {
						close('sheet');
						startVoice(`Declining: ${d.title}`, d.taskId, d);
					}
				},
				{ label: 'Decline without a note', run: () => void declineNow(d) },
				{ label: 'Cancel', run: () => close('sheet') }
			]
		);
	}
	async function declineNow(d: TvDecision, note?: string) {
		close('sheet');
		const r = await tv.decide(d.id, 'decline', note ? { note } : {});
		if (r.ok) say('Declined · Firstmate will ask what you want instead');
		else if (r.phone) toPhone(d);
		else say(r.message, true);
	}

	async function pick(d: TvDecision, option: string, label: string) {
		const r = await tv.decide(d.id, 'approve', { pick: option });
		if (r.ok) say(`Answered: ${label}`);
		else if (r.phone) toPhone(d);
		else say(r.message, true);
	}

	async function toPhone(d: TvDecision) {
		if (!screenOn) {
			return showSheet(
				'Finish this on your phone',
				'It needs your passkey, so the TV can’t take it. Open Wheelhouse on your phone or laptop: it waits for you in Decisions.',
				[{ label: 'OK', gold: true, run: () => close('sheet') }]
			);
		}
		const sent = await handoff(d.title, cardHref(d.id));
		if ('url' in sent)
			showSheet(
				'Finish this on your phone',
				'It needs your passkey, so the TV can’t take it. It is waiting on My machines; or scan this with your phone.',
				[{ label: 'OK', gold: true, run: () => close('sheet') }],
				sent.qr
			);
		else say(sent.message, true);
	}

	/* --------------------------------------------------------------- voice */
	type Recognition = {
		lang: string;
		interimResults: boolean;
		onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
		onend: (() => void) | null;
		onerror: (() => void) | null;
		start: () => void;
		abort: () => void;
	};
	let rec: Recognition | null = null;
	const Speech = () =>
		(
			globalThis as {
				SpeechRecognition?: new () => Recognition;
				webkitSpeechRecognition?: new () => Recognition;
			}
		).SpeechRecognition ??
		(globalThis as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;
	/** The Android TV app (tv/android): its own recogniser hears the remote's mic, as WebView has no SpeechRecognition. */
	const tvApp = () =>
		(globalThis as { WheelhouseAndroid?: { postMessage: (m: string) => void } }).WheelhouseAndroid;

	function startVoice(ctx: string, about: string | null = null, decline: TvDecision | null = null) {
		voice = { ctx, taskId: about, decline, phase: 'listening', said: '' };
		open('voice');
		listen();
	}
	function listen() {
		if (!voice) return;
		voice.said = '';
		const app = tvApp();
		if (app) {
			voice.phase = 'listening';
			app.postMessage(JSON.stringify({ type: 'listen', lang: navigator.language || 'en-GB' }));
			return;
		}
		const S = Speech();
		if (!S) {
			voice.phase = 'typing';
			return;
		}
		voice.phase = 'listening';
		try {
			rec = new S();
			rec.lang = navigator.language || 'en-GB';
			rec.interimResults = true;
			rec.onresult = (e) => {
				if (voice)
					voice.said = Array.from(e.results)
						.map((r) => r[0].transcript)
						.join(' ')
						.slice(0, REPLY_MAX);
			};
			rec.onend = () => heard();
			rec.onerror = () => {
				if (voice && !voice.said) voice.phase = 'typing';
			};
			rec.start();
		} catch {
			voice.phase = 'typing';
		}
	}
	function heard() {
		rec = null;
		if (!voice) return;
		if (voice.said.trim()) {
			voice.phase = 'heard';
			void settle(stage?.querySelector<HTMLElement>('[data-layer="voice"] [data-first]'));
		} else if (voice.phase === 'listening') voice.phase = 'typing';
	}
	function stopListening() {
		tvApp()?.postMessage(JSON.stringify({ type: 'stop' }));
		rec?.abort();
		rec = null;
		voice = null;
	}
	async function sendVoice() {
		const v = voice;
		if (!v || !v.said.trim()) return;
		close('voice');
		if (v.decline) return declineNow(v.decline, v.said.trim());
		const r = await tv.reply(v.said.trim(), v.taskId);
		say(r.ok ? 'Sent to Firstmate' : r.message, !r.ok);
	}
	/** Speech from the Android TV app's recogniser, as it comes: what it has heard so far. */
	function hearing(text: string) {
		if (voice?.phase === 'listening') voice.said = String(text).slice(0, REPLY_MAX);
	}
	/** The Android TV app's recogniser is done: what it heard, or '' (then typing). */
	function transcript(text = '') {
		if (!voice) return;
		voice.said = String(text).slice(0, REPLY_MAX);
		heard();
	}
	/**
	 * Back from the Android TV app: false when there is nothing left to go back from (the rail is
	 * open on the Bridge), and the app closes.
	 */
	function appBack(): boolean {
		if (!layers.length && screen === 'bridge' && focus.inRail()) return false;
		press('back');
		return true;
	}

	function mic() {
		if (layers.includes('voice')) return;
		if (screen === 'task' && task) startVoice(`Replying on: ${task.title}`, task.id);
		else if (screen === 'health') startVoice('Replying on: Health');
		else startVoice('Talking to Firstmate');
	}

	/* ------------------------------------------------------- the full preview */
	function fullPreview() {
		if (!task?.preview) return;
		preview = {
			src: previewHref(task.preview, remote),
			title: `${task.project} · ${task.title}`,
			y: 0,
			calm: false
		};
		open('preview');
		calmSoon();
	}
	let calmTimer: ReturnType<typeof setTimeout> | undefined;
	function calmSoon() {
		clearTimeout(calmTimer);
		calmTimer = setTimeout(() => {
			if (preview) preview.calm = true;
		}, 3000);
	}

	/* ---------------------------------------------------------- hold OK to approve */
	let holding: { el: HTMLElement; start: number; raf: number } | null = null;
	function holdDown(): boolean {
		const el = focus.focused;
		if (!el?.dataset.hold || holding) return !!holding;
		const start = performance.now();
		const step = () => {
			if (!holding) return;
			const p = Math.min(1, (performance.now() - start) / HOLD_MS);
			el.style.setProperty('--p', String(p));
			if (p >= 1) {
				holding = null;
				el.style.setProperty('--p', '0');
				void approve(el.dataset.hold!);
				return;
			}
			holding.raf = requestAnimationFrame(step);
		};
		holding = { el, start, raf: requestAnimationFrame(step) };
		return true;
	}
	function holdUp() {
		if (!holding) return;
		cancelAnimationFrame(holding.raf);
		holding.el.style.setProperty('--p', '0');
		holding = null;
		say('Keep holding OK to approve');
	}

	/* --------------------------------------------------------------- keys */
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	function awake() {
		clearTimeout(idleTimer);
		idleTimer = setTimeout(() => {
			if (!layers.length) open('ambient');
		}, IDLE_MS);
	}

	function press(k: TvKey) {
		hint = false;
		awake();
		const top = layers.at(-1);
		if (top === 'ambient') return close('ambient');
		if (top === 'preview' && (k === 'up' || k === 'down')) {
			if (preview) {
				preview.y = Math.max(0, Math.min(2160, preview.y + (k === 'down' ? 360 : -360)));
				preview.calm = false;
				calmSoon();
			}
			return;
		}
		if (k === 'ok') {
			if (!holdDown()) focus.focused?.click();
			return;
		}
		if (k === 'up' || k === 'down' || k === 'left' || k === 'right') {
			focus.move(k);
			railOpen = focus.inRail() && !layers.length;
			return;
		}
		if (k === 'back') return back();
		if (k === 'home') return home();
		if (k === 'mic') return mic();
		if (k === 'idle' && !layers.length) open('ambient');
	}

	function keydown(e: KeyboardEvent) {
		const typing = e.target instanceof HTMLInputElement;
		if (typing && e.key === 'Enter') {
			e.preventDefault();
			return void sendVoice();
		}
		if (typing && !['ArrowUp', 'ArrowDown', 'Escape'].includes(e.key)) return;
		const k = tvKey(e.key);
		if (!k) return;
		e.preventDefault();
		if (typing) (e.target as HTMLElement).blur();
		if (e.repeat) return;
		press(k);
	}
	function keyup(e: KeyboardEvent) {
		if (tvKey(e.key) === 'ok') {
			e.preventDefault();
			holdUp();
		}
	}
	/** A pointer picks what it lands on, as on a phone-cast; the remote stays the main way in. */
	function pointerdown(e: PointerEvent) {
		hint = false;
		awake();
		if (layers.at(-1) === 'ambient') return close('ambient');
		const el = (e.target as HTMLElement).closest<HTMLElement>('[data-f]');
		if (!el || !focus.focusables().includes(el)) return;
		focus.set(el);
		railOpen = focus.inRail() && !layers.length;
		if (el.dataset.hold) {
			holdDown();
			addEventListener('pointerup', holdUp, { once: true });
		}
	}

	/* ------------------------------------------------------------------ start */
	onMount(() => {
		fit();
		const stop = tv.start(data.tv, (page.data.sessionToken as string) ?? '');
		const clock = setInterval(() => (now = Date.now()), 10_000);
		const hintTimer = setTimeout(() => (hint = false), 8000);
		(window as { wheelhouseTv?: unknown }).wheelhouseTv = {
			hearing,
			transcript,
			unheard: () => transcript(),
			back: appBack,
			mic: () => press('mic')
		};
		if (screenOn) void signOutHref().then((h) => (signOut = h));
		const start = decodeURIComponent(location.hash.slice(1));
		if (start.startsWith('task=')) void openTask(start.slice(5));
		else if (start === 'decisions' || start === 'health' || start === 'fleet') go(start, false);
		else if (start === 'ambient') open('ambient');
		else void settle();
		awake();
		return () => {
			stop();
			clearInterval(clock);
			clearTimeout(hintTimer);
			clearTimeout(idleTimer);
		};
	});

	// A task's lanes and facts follow the state: read again as it changes.
	$effect(() => {
		void view;
		const id = taskId;
		if (screen !== 'task' || !id) return;
		void tv.task(id).then((d) => {
			if (d && taskId === id) detail = d;
		});
	});
	// Keep focus on the page when a re-render took the focused element away.
	$effect(() => {
		void view;
		void tick().then(() => focus.refresh());
	});
</script>

<svelte:head><title>Wheelhouse TV</title></svelte:head>
<svelte:window onkeydown={keydown} onkeyup={keyup} onresize={fit} />

<div class="tvwrap" bind:this={wrap}>
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="tvapp"
		bind:this={stage}
		style="transform: scale({scale}); left: {offset.x}px; top: {offset.y}px"
		onpointerdown={pointerdown}
	>
		<div class="shell" class:rail-open={railOpen}>
			<nav class="rail" data-rail data-group="rail">
				<div class="logo"><Icon name="anchor" /></div>
				<button
					type="button"
					tabindex="-1"
					class="ri"
					class:cur={screen === 'bridge' || screen === 'task'}
					data-f
					onclick={() => go('bridge')}><Icon name="bridge" /><span class="lab">Bridge</span></button
				>
				<button
					type="button"
					tabindex="-1"
					class="ri"
					class:cur={screen === 'decisions'}
					data-f
					onclick={() => go('decisions')}
				>
					<Icon name="flag" /><span class="lab">Decisions</span>
					{#if waiting}<span class="badge">{waiting}</span><span class="pip"></span>{/if}
				</button>
				<button
					type="button"
					tabindex="-1"
					class="ri"
					class:cur={screen === 'health'}
					data-f
					onclick={() => go('health')}><Icon name="health" /><span class="lab">Health</span></button
				>
				<button
					type="button"
					tabindex="-1"
					class="ri"
					class:cur={screen === 'fleet'}
					data-f
					onclick={() => go('fleet')}><Icon name="fleet" /><span class="lab">Fleet</span></button
				>
				<div class="spacer"></div>
				<button
					type="button"
					tabindex="-1"
					class="ri"
					data-f
					onclick={() => startVoice('Talking to Firstmate')}
					><Icon name="mic" /><span class="lab">Talk to Firstmate</span></button
				>
				<button type="button" tabindex="-1" class="ri" data-f onclick={() => open('ambient')}
					><Icon name="moon" /><span class="lab">Ambient</span></button
				>
				{#if signOut}
					<button
						type="button"
						tabindex="-1"
						class="ri"
						data-f
						onclick={() => signOut && location.assign(signOut)}
						><Icon name="signout" /><span class="lab">Sign out this TV</span></button
					>
				{/if}
			</nav>
			<div class="topbar">
				{#if view}
					<span class="watch" class:off={!view.onWatch || tv.offline}>
						<span class="dot"></span>{tv.offline
							? 'Reconnecting…'
							: view.onWatch
								? 'Firstmate on watch'
								: 'Firstmate can’t be reached'}
					</span>
				{/if}
				<span class="clock">{hhmm(now)}</span>
			</div>

			{#if !view}
				<section class="screen">
					<div class="head">
						<h1>Wheelhouse</h1>
						<p class="sub">Coming aboard…</p>
					</div>
				</section>
			{:else if screen === 'bridge'}
				<Bridge {view} {now} onopen={(id) => void openTask(id)} />
			{:else if screen === 'task' && task}
				<TaskScreen
					{task}
					{detail}
					decision={taskDecision}
					preview={task.preview ? previewHref(task.preview, remote) : null}
					ondecline={decline}
					onphone={(d) => void toPhone(d)}
					onvoice={() => startVoice(`Replying on: ${task.title}`, task.id)}
					onpreview={fullPreview}
					ondecisions={() => go('decisions')}
				/>
			{:else if screen === 'task'}
				<section class="screen">
					<div class="head">
						<h1>That task has left the bridge</h1>
						<p class="sub">It is no longer on the task rail. Back returns to the Bridge.</p>
					</div>
				</section>
			{:else if screen === 'decisions'}
				<Decisions
					decisions={view.decisions}
					canAnswer={view.canAnswer}
					ondecline={decline}
					onpick={(d, o, l) => void pick(d, o, l)}
					onphone={(d) => void toPhone(d)}
					onopen={(id) => void openTask(id)}
					onvoice={(d) => startVoice(`Answering: ${d.title}`, d.taskId)}
				/>
			{:else if screen === 'health'}
				<Health health={view.health} onvoice={() => startVoice('Replying on: Health')} />
			{:else if screen === 'fleet'}
				<Fleet fleet={view.fleet} {now} />
			{/if}
		</div>

		{#if layers.includes('preview') && preview}
			<div class="layer preview" class:calm={preview.calm} data-layer="preview">
				<div class="page">
					<iframe
						src={preview.src}
						title={preview.title}
						tabindex="-1"
						style="transform: translateY(-{preview.y}px)"
					></iframe>
				</div>
				<div class="chip">
					<span class="live">LIVE</span>{preview.title}<span class="k"
						>↑↓ scroll · Back to return</span
					>
				</div>
			</div>
		{/if}

		{#if layers.includes('voice') && voice}
			<div
				class="layer voice"
				class:listening={voice.phase === 'listening'}
				class:heard={voice.phase === 'heard'}
				data-layer="voice"
			>
				<div class="scrim"></div>
				<div class="box">
					<div class="ctx">{voice.ctx}</div>
					<div class="mic"><Icon name="mic" /></div>
					{#if voice.phase === 'typing'}
						<div class="state">
							{#if tvApp()}
								Nothing heard. Say it again, or type it here.
							{:else}
								Say it with your remote’s mic in the Wheelhouse TV app, or type it here.
							{/if}
						</div>
						<!-- svelte-ignore a11y_autofocus -->
						<input
							class="said"
							data-f
							data-first
							maxlength={REPLY_MAX}
							bind:value={voice.said}
							placeholder="Your reply to Firstmate"
							autofocus
							onfocus={(e) => focus.set(e.currentTarget, true)}
						/>
					{:else}
						<div class="state">{voice.phase === 'listening' ? 'Listening…' : 'Is that right?'}</div>
						<div class="said">{voice.said}</div>
					{/if}
					<div class="opts">
						<button
							type="button"
							tabindex="-1"
							class="btn gold"
							data-f
							data-first={voice.phase === 'heard' ? '' : undefined}
							onclick={() => void sendVoice()}
							><Icon name="send" />{voice.decline
								? 'Decline with this note'
								: 'Send to Firstmate'}</button
						>
						{#if Speech() || tvApp()}<button
								type="button"
								tabindex="-1"
								class="btn"
								data-f
								onclick={listen}>Say it again</button
							>{/if}
						<button type="button" tabindex="-1" class="btn" data-f onclick={() => close('voice')}
							>Cancel</button
						>
					</div>
				</div>
			</div>
		{/if}

		{#if layers.includes('sheet') && sheet}
			<div class="layer sheet" data-layer="sheet">
				<div class="scrim"></div>
				<div class="box">
					<h2>{sheet.title}</h2>
					<p>{sheet.text}</p>
					{#if sheet.qr}
						<!-- The gateway's QR code of the hand-off's link, drawn as an image so it can run nothing. -->
						<div class="qrrow">
							<img
								class="qr"
								src="data:image/svg+xml;charset=utf-8,{encodeURIComponent(sheet.qr)}"
								alt="A QR code of the link to this decision"
							/>
						</div>
					{/if}
					<div class="opts">
						{#each sheet.opts as o, i (o.label)}
							<button
								type="button"
								tabindex="-1"
								class="btn"
								class:gold={o.gold}
								data-f
								data-first={i === 0 ? '' : undefined}
								onclick={o.run}>{o.label}</button
							>
						{/each}
					</div>
				</div>
			</div>
		{/if}

		{#if layers.includes('ambient') && view}
			<div class="layer ambient" data-layer="ambient"><Ambient {view} {now} /></div>
		{/if}

		<div class="toast" class:show={!!toast} class:bad={toast?.bad}>
			<Icon name={toast?.bad ? 'alert' : 'check'} /><span>{toast?.text ?? ''}</span>
		</div>
		<div class="keyhint" class:gone={!hint}>
			<b>Arrows</b> move · <b>Enter</b> OK (hold to approve) · <b>Esc</b> Back · <b>H</b> home ·
			<b>M</b>
			mic · <b>I</b> idle
		</div>
	</div>
</div>
