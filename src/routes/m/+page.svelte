<script lang="ts">
	import '$lib/components/phone/phone.css';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { House, Inbox, KeyRound, Mic, Paperclip, Radio, Ship, Stethoscope } from '@lucide/svelte';
	import type { RemoteView } from '$lib/cloud';
	import { passkeyPrompt } from '$lib/client/passkey.svelte';
	import { decide, reply } from '$lib/client/simple';
	import { previewHref, tv } from '$lib/client/tv.svelte';
	import {
		DECLINED_ON_PHONE,
		fullHref,
		parseRoute,
		routeHash,
		UNDO_MS,
		weightOf,
		type PhoneRoute,
		type PhoneScreen,
		type TaskTab,
		type TerminalTarget
	} from '$lib/phone';
	import type { TvDecision, TvTask, TvTaskDetail } from '$lib/tv';
	import Bridge from '$lib/components/phone/Bridge.svelte';
	import Decisions from '$lib/components/phone/Decisions.svelte';
	import Fleet from '$lib/components/phone/Fleet.svelte';
	import Health from '$lib/components/phone/Health.svelte';
	import Home from '$lib/components/phone/Home.svelte';
	import MenuSheet from '$lib/components/phone/MenuSheet.svelte';
	import ReplySheet from '$lib/components/phone/ReplySheet.svelte';
	import TaskScreen from '$lib/components/phone/TaskScreen.svelte';
	import TerminalView from '$lib/components/phone/TerminalView.svelte';
	import Vault from '$lib/components/phone/Vault.svelte';
	import Voice from '$lib/components/phone/Voice.svelte';
	import type { PageData } from './$types';

	/**
	 * Wheelhouse's simple phone view (lib/phone.ts): five tabs (Home, Bridge, Decisions,
	 * Health, Fleet), a reply dock above them on every screen, a focused task with its
	 * preview and timeline, the vault and a roomy terminal, and Full Wheelhouse one tap
	 * away. It reads what the TV reads (lib/client/tv.svelte.ts) and keeps its place in
	 * the address's fragment, so the back gesture and a shared link both work.
	 */
	let { data }: { data: PageData } = $props();

	const token = $derived((page.data.sessionToken as string) ?? '');
	const remote = $derived((page.data.remote as RemoteView | null | undefined) ?? null);
	const view = $derived(tv.state ?? data.tv);

	let route = $state<PhoneRoute>({ screen: 'home', task: null, tab: 'overview' });
	let now = $state(Date.now());
	let detail = $state<TvTaskDetail | null>(null);
	let toast = $state<{ text: string; bad?: boolean; undo?: () => void } | null>(null);
	let busy = $state<string | null>(null);
	let flash = $state<string | null>(null);
	let replying = $state<{ about: TvTask | null; text: string } | null>(null);
	let speaking = $state<{ about: TvTask | null } | null>(null);
	let declining = $state<{ d: TvDecision; reason: string | null; note: string } | null>(null);
	let terminal = $state<TerminalTarget | null>(null);
	let fullPreview = $state(false);
	let menu = $state(false);
	/** How many screens deep this page went itself, so Back can step back through them. */
	let depth = 0;

	const task = $derived(
		route.screen === 'task' ? (view.tasks.find((t) => t.id === route.task) ?? null) : null
	);
	const taskDecision = $derived(
		task?.call ? (view.decisions.find((d) => d.id === task.call) ?? null) : null
	);
	const waiting = $derived(view.decisions.filter((d) => !d.sent).length);
	const full = $derived(fullHref(route));
	const preview = $derived(task?.preview ? previewHref(task.preview, remote) : null);

	/* ------------------------------------------------------------------ routing */
	function go(r: PhoneRoute, replace = false) {
		const h = routeHash(r) || location.pathname;
		// A screen is never an overlay's step, even one that replaces it.
		const state = { ...history.state };
		delete state.layer;
		if (replace) history.replaceState(state, '', h);
		else {
			history.pushState(state, '', h);
			depth++;
		}
		route = r;
	}
	const screen = (s: PhoneScreen) => go({ screen: s, task: null, tab: 'overview' });
	const openTask = (id: string, tab: TaskTab = 'overview') =>
		go({ screen: 'task', task: id, tab }, route.screen === 'task');
	function back() {
		if (depth > 0) history.back();
		else go({ screen: 'home', task: null, tab: 'overview' }, true);
	}
	/**
	 * A sheet, the voice overlay, a full-screen preview or the terminal takes a step in the
	 * history of its own, so the phone's back gesture closes it rather than leaving the screen.
	 */
	function layer(open: () => void) {
		if (!history.state?.layer) {
			history.pushState({ ...history.state, layer: true }, '', location.href);
			depth++;
		}
		open();
	}
	function closeLayers() {
		terminal = null;
		replying = null;
		speaking = null;
		declining = null;
		fullPreview = false;
		menu = false;
	}
	const dismiss = () => (history.state?.layer ? history.back() : closeLayers());

	function openDecision(id: string) {
		screen('decisions');
		flash = id;
		setTimeout(() => {
			document.querySelector(`[data-decision="${CSS.escape(id)}"]`)?.scrollIntoView({
				block: 'center',
				behavior: 'smooth'
			});
		}, 60);
		setTimeout(() => (flash = null), 1500);
	}

	// A task's lanes and facts: read when it opens, and again (a moment later) as the state moves.
	$effect(() => {
		const id = route.task;
		void tv.state;
		if (!id) {
			detail = null;
			return;
		}
		const t = setTimeout(
			async () => {
				const d = await tv.task(id);
				if (route.task === id) detail = d;
			},
			detail?.task.id === id ? 400 : 0
		);
		return () => clearTimeout(t);
	});

	/* ---------------------------------------------------------------- decisions */
	let toastTimer: ReturnType<typeof setTimeout> | null = null;
	function say(text: string, opts: { bad?: boolean; undo?: () => void; ms?: number } = {}) {
		toast = { text, bad: opts.bad, undo: opts.undo };
		if (toastTimer) clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toast = null), opts.ms ?? 3200);
	}

	/** Quick approvals waiting out their Undo, by decision. */
	const pending: Record<string, { timer: ReturnType<typeof setTimeout>; send: () => void }> = {};

	async function run(
		d: TvDecision,
		action: 'approve' | 'decline',
		extra: { pick?: string; note?: string } = {}
	) {
		busy = d.id;
		const what = action === 'approve' ? `${d.approve}: ${d.taskTitle}` : `Decline: ${d.taskTitle}`;
		const r = await decide(token, d.id, action, extra, what);
		busy = null;
		if (r.ok)
			say(
				action === 'approve'
					? `Sent · ${d.approve.toLowerCase()}`
					: 'Declined · Firstmate will ask what you want'
			);
		else say(r.message, { bad: true, ms: 5000 });
	}

	function approve(d: TvDecision, pick?: string) {
		if (!view.canAnswer) return say('Answering is off: messaging isn’t set up.', { bad: true });
		if (weightOf(d, data.passkey) !== 'quick') return void run(d, 'approve', pick ? { pick } : {});
		// One tap, with Undo: it goes once the toast has had its moment.
		busy = d.id;
		const send = () => {
			delete pending[d.id];
			void run(d, 'approve');
		};
		const timer = setTimeout(send, UNDO_MS);
		pending[d.id] = { timer, send };
		say(`${d.approve} · sending`, {
			ms: UNDO_MS,
			undo: () => {
				clearTimeout(timer);
				delete pending[d.id];
				busy = null;
				say('Undone. Nothing was sent.');
			}
		});
	}

	const REASONS = ['Not now', 'Needs changes first', 'Wrong approach', 'Ask me first'];
	function decline(d: TvDecision) {
		layer(() => (declining = { d, reason: null, note: '' }));
	}
	function sendDecline() {
		if (!declining) return;
		const { d, reason, note } = declining;
		dismiss();
		const words = [reason, note.trim()].filter(Boolean).join(': ');
		void run(d, 'decline', { note: words || DECLINED_ON_PHONE });
	}

	/* ------------------------------------------------------------------- replies */
	async function sendSpoken(text: string) {
		const about = speaking?.about ?? null;
		dismiss();
		const r = await reply(token, text, about?.id ?? null, []);
		if (r.ok) say('Sent to Firstmate');
		else say(r.message, { bad: true, ms: 5000 });
	}

	/* --------------------------------------------------------------------- start */
	onMount(() => {
		const stop = tv.start(data.tv, token);
		route = parseRoute(location.hash);
		const clock = setInterval(() => (now = Date.now()), 30_000);
		const onpop = () => {
			closeLayers();
			route = parseRoute(location.hash);
			depth = Math.max(0, depth - 1);
		};
		// A quick approval still waiting goes now if the phone puts the page away.
		const onhide = () => {
			if (document.visibilityState === 'hidden')
				for (const p of Object.values(pending)) {
					clearTimeout(p.timer);
					p.send();
				}
		};
		const onkey = (e: KeyboardEvent) => {
			if (route.screen !== 'task' || !task || (e.target as HTMLElement).closest('input, textarea'))
				return;
			if (terminal || replying || speaking || declining) return;
			const i = view.tasks.findIndex((t) => t.id === task.id);
			const next =
				e.key === 'ArrowRight'
					? view.tasks[i + 1]
					: e.key === 'ArrowLeft'
						? view.tasks[i - 1]
						: null;
			if (next) openTask(next.id, route.tab);
		};
		addEventListener('popstate', onpop);
		document.addEventListener('visibilitychange', onhide);
		addEventListener('keydown', onkey);
		return () => {
			stop();
			clearInterval(clock);
			removeEventListener('popstate', onpop);
			document.removeEventListener('visibilitychange', onhide);
			removeEventListener('keydown', onkey);
		};
	});

	const TABS: { id: PhoneScreen; label: string; Icon: typeof House }[] = [
		{ id: 'home', label: 'Home', Icon: House },
		{ id: 'bridge', label: 'Bridge', Icon: Ship },
		{ id: 'decisions', label: 'Decisions', Icon: Inbox },
		{ id: 'health', label: 'Health', Icon: Stethoscope },
		{ id: 'fleet', label: 'Fleet', Icon: Radio }
	];
	const tabOf = (s: PhoneScreen): PhoneScreen =>
		s === 'task' ? 'bridge' : s === 'vault' ? 'home' : s;
</script>

<svelte:head>
	<title>Wheelhouse</title>
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
</svelte:head>

<div class="phone" data-simple>
	{#if tv.offline}<div class="offline" role="status">Reconnecting to Wheelhouse…</div>{/if}
	<div class="screens">
		{#if route.screen === 'task' && task}
			{#key task.id}
				<TaskScreen
					{view}
					{task}
					detail={detail?.task.id === task.id ? detail : null}
					decision={taskDecision}
					tab={route.tab}
					passkey={data.passkey}
					{now}
					{full}
					{preview}
					{busy}
					onback={back}
					onnav={(id) => openTask(id, route.tab)}
					ontab={(t) => go({ ...route, tab: t }, true)}
					onapprove={approve}
					ondecline={decline}
					onshort={() => say('Keep holding to approve')}
					onreply={() => layer(() => (replying = { about: task, text: '' }))}
					onterminal={() =>
						layer(() => (terminal = { kind: 'task', id: task.id, title: task.title }))}
					onpreview={() => layer(() => (fullPreview = true))}
				/>
			{/key}
		{:else if route.screen === 'task'}
			<section class="screen">
				<p class="empty">That task isn’t on the water any more.</p>
				<button type="button" class="btn" onclick={() => screen('bridge')}
					>Back to the Bridge</button
				>
			</section>
		{:else if route.screen === 'bridge'}
			<Bridge {view} {now} {full} onopen={(id) => openTask(id)} />
		{:else if route.screen === 'decisions'}
			<Decisions
				{view}
				passkey={data.passkey}
				{full}
				{flash}
				{busy}
				onapprove={approve}
				ondecline={decline}
				onshort={() => say('Keep holding to approve')}
				onopen={(id) => openTask(id)}
			/>
		{:else if route.screen === 'health'}
			<Health {view} {full} />
		{:else if route.screen === 'fleet'}
			<Fleet {view} {full} />
		{:else if route.screen === 'vault'}
			<Vault {token} {full} {now} />
		{:else}
			<Home
				{view}
				{now}
				{full}
				ontask={(id) => openTask(id)}
				ondecision={openDecision}
				ondecisions={() => screen('decisions')}
				onmenu={() => layer(() => (menu = true))}
			/>
		{/if}
	</div>

	<div class="dock">
		<button
			type="button"
			class="fieldbtn"
			onclick={() => layer(() => (replying = { about: task, text: '' }))}
			><span>{task ? `Reply about “${task.title}”` : 'Reply to Firstmate…'}</span></button
		>
		<button
			type="button"
			class="round"
			aria-label="Attach a file"
			onclick={() => layer(() => (replying = { about: task, text: '' }))}
			><Paperclip size={18} aria-hidden="true" /></button
		>
		<button
			type="button"
			class="round mic"
			aria-label="Say it"
			onclick={() => layer(() => (speaking = { about: task }))}
			><Mic size={20} aria-hidden="true" /></button
		>
	</div>

	<nav class="tabbar" aria-label="Simple view">
		{#each TABS as t (t.id)}
			<button
				type="button"
				class:cur={tabOf(route.screen) === t.id}
				aria-current={tabOf(route.screen) === t.id ? 'page' : undefined}
				onclick={() => screen(t.id)}
			>
				<t.Icon size={21} strokeWidth={1.75} aria-hidden="true" />{t.label}
				{#if t.id === 'decisions' && waiting}<span class="badge">{waiting}</span>{/if}
			</button>
		{/each}
	</nav>

	{#if menu}
		<MenuSheet
			{full}
			onclose={dismiss}
			onterminal={() => {
				menu = false;
				terminal = { kind: 'firstmate' };
			}}
			onvault={() => {
				closeLayers();
				go({ screen: 'vault', task: null, tab: 'overview' }, true);
			}}
		/>
	{/if}

	{#if replying}
		<ReplySheet
			about={replying.about}
			initial={replying.text}
			{token}
			onclose={dismiss}
			onsent={() => {
				dismiss();
				say('Sent to Firstmate');
			}}
			onvoice={() => {
				speaking = { about: replying?.about ?? null };
				replying = null;
			}}
		/>
	{/if}

	{#if speaking}
		<Voice
			ctx={speaking.about ? `About “${speaking.about.title}”` : 'To Firstmate'}
			onsend={sendSpoken}
			onedit={(text) => {
				replying = { about: speaking?.about ?? null, text };
				speaking = null;
			}}
			onclose={dismiss}
		/>
	{/if}

	{#if declining}
		<div class="ov">
			<button type="button" class="scrim" aria-label="Close" onclick={dismiss}></button>
			<div class="sheet" role="dialog" aria-label="Decline">
				<div class="hd"></div>
				<h2>Decline: {declining.d.taskTitle}</h2>
				<p>Firstmate changes course and asks what you want instead. Say why, if you like.</p>
				<div class="chips" style="margin-top:14px">
					{#each REASONS as r (r)}
						<button
							type="button"
							class="chip"
							class:on={declining.reason === r}
							onclick={() => declining && (declining.reason = declining.reason === r ? null : r)}
							>{r}</button
						>
					{/each}
				</div>
				<textarea
					bind:value={declining.note}
					placeholder="A note for Firstmate (optional)"
					maxlength="500"></textarea>
				<div class="opts">
					<button type="button" class="btn big danger" onclick={sendDecline}>Decline</button>
					<button type="button" class="btn" onclick={dismiss}>Keep it open</button>
				</div>
			</div>
		</div>
	{/if}

	{#if passkeyPrompt.ask}
		<div class="ov" style="z-index:70">
			<button
				type="button"
				class="scrim"
				aria-label="Cancel"
				onclick={() => passkeyPrompt.answer(false)}
			></button>
			<div class="sheet" role="dialog" aria-label="Approve with your passkey">
				<div class="hd"></div>
				<div class="pk"><div class="ring"><KeyRound size={46} aria-hidden="true" /></div></div>
				<h2>Approve with your passkey</h2>
				<p>{passkeyPrompt.what}. {passkeyPrompt.ask.message}</p>
				<div class="opts">
					<button type="button" class="btn big work" onclick={() => passkeyPrompt.answer(true)}
						><KeyRound size={18} aria-hidden="true" />Use passkey</button
					>
					<button type="button" class="btn" onclick={() => passkeyPrompt.answer(false)}
						>Cancel</button
					>
				</div>
			</div>
		</div>
	{/if}

	{#if fullPreview && preview && task}
		<div class="fullscr" role="dialog" aria-label="Preview">
			<div class="fstop">
				<button type="button" class="pill" onclick={dismiss}>Done</button>
				<span class="u"><b>{task.title}</b>{task.preview}</span>
			</div>
			<iframe src={preview} title="Preview of {task.title}"></iframe>
		</div>
	{/if}

	{#if terminal}
		{#key terminal}
			<TerminalView target={terminal} {token} onclose={dismiss} />
		{/key}
	{/if}

	{#if toast}
		<div class="toast" class:bad={toast.bad} role="status">
			<span>{toast.text}</span>
			{#if toast.undo}<button type="button" onclick={() => toast?.undo?.()}>Undo</button>{/if}
		</div>
	{/if}
</div>
