<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { page } from '$app/state';
	import { currentFleet, live } from '$lib/client/live.svelte';
	import { firstmateChat } from '$lib/client/chat.svelte';
	import { slots } from '$lib/client/slots.svelte';
	import { slotKey } from '$lib/plugins/keys';
	import { harbour } from '$lib/harbour';
	import { chatDecision, chatDraft, chatMention } from '$lib/chat/mention';
	import Chat from '$lib/components/firstmate/Chat.svelte';
	import ResizableRail from '$lib/components/wh/ResizableRail.svelte';
	import { homeLayout } from '$lib/client/layout.svelte';
	import { composerBus } from '$lib/components/firstmate/bus.svelte';
	import { openedDecisions } from '$lib/client/opened.svelte';
	import { railInsights } from '$lib/client/insights.svelte';
	import { calls } from '$lib/client/calls.svelte';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import RailColumn, { savedColumn, type Column } from '$lib/components/sea/RailColumn.svelte';
	import StreamHead from '$lib/components/sea/StreamHead.svelte';

	/**
	 * The home page: one pane for talking to Firstmate and keeping an eye on the
	 * fleet. The chat fills the width; the rail on the right (resizable, and a
	 * sheet on narrow screens) lists what needs the captain and what is in play.
	 * The full board is the Harbour tab. The chat reads one thread at a time
	 * from the header's project (`?project=`, which scopes the rail too) or a
	 * topic or Unsorted (`?thread=`, the chat alone).
	 *
	 * With At sea on (Settings → Experimental features), the rail's column
	 * toggles between On deck and At sea, the fleet as ships (Sea.svelte), the
	 * choice remembered in this browser. Picking a ship (`?ship=<task id>`,
	 * which opens At sea; `?task=` on any page is an old task link) reads the
	 * chat as that task's stream: its latest messages, sent in its thread,
	 * under a heading with its task page and the way back to the whole chat.
	 */
	let { data } = $props();

	const fleet = $derived(currentFleet());
	const scope = $derived(page.url.searchParams.get('project'));
	const thread = $derived(page.url.searchParams.get('thread') ?? scope);
	function pickThread(topic: string | null) {
		const project = topic && fleet?.projects.some((p) => p.id === topic);
		const q = !topic
			? ''
			: project
				? `?project=${encodeURIComponent(topic)}`
				: `?thread=${encodeURIComponent(topic)}`;
		void goto(`/${q}`, { noScroll: true, keepFocus: true });
	}
	const tasks = $derived((fleet?.tasks ?? []).filter((t) => !scope || t.projectId === scope));

	// At sea: the rail's column as ships, and a ship's task as the chat's stream.
	const LATEST = 6;
	const atSea = $derived(!!(page.data.features as { atSea?: boolean } | undefined)?.atSea);
	const shipId = $derived(atSea ? page.url.searchParams.get('ship') : null);
	const shipTask = $derived(
		shipId ? ((fleet?.tasks ?? []).find((t) => t.id === shipId) ?? null) : null
	);
	let column = $state<Column>('deck');
	// A ship in the address (`/?ship=`, as On deck's page links it) opens the column at sea.
	$effect(() => {
		if (shipId) untrack(() => (column = 'sea'));
	});
	/** Reads the chat as a ship's task's stream, or (null, or the flagship) the whole chat again. */
	function pickShip(id: string | null) {
		const url = new URL(page.url);
		if (id && id !== 'firstmate') url.searchParams.set('ship', id);
		else url.searchParams.delete('ship');
		void goto(url, { noScroll: true, keepFocus: true, replaceState: true });
		// On a narrow screen the sea is a sheet over the chat: the stream shows once it is put away.
		if (id && id !== 'firstmate' && !wide) railOpen = false;
	}
	const h = $derived(harbour(tasks, live.now));
	const waiting = $derived(h.needsYou.length + h.stepFailed.length);
	const pluginEntries = $derived(slots.entries(slotKey.fleet, data.slots, data.slotsAt));
	const cards = $derived(pluginEntries.filter((e) => e.slot === 'home.card'));
	// The rail's insights: from this page load, then refreshed each minute.
	$effect(() => railInsights.seed(data.insights));
	const insights = $derived(railInsights.value ?? data.insights);
	$effect(() => {
		void live.revision;
		slots.refresh(slotKey.fleet, data.slotsAt);
	});

	// `/?chat=<task id>` (a task page's "Ask Firstmate about this") starts a message mentioning it, once;
	// `&draft=<text>` (or `/?draft=` alone) adds words after it, e.g. "I'd decide differently".
	// `/?decision=<card id>` (a decision's Chat about this) brings that decision into the chat.
	const mention = chatMention();
	const takeDraft = chatDraft();
	// Only once mounted: replaceState before the router starts throws and stops the page loading.
	let mounted = $state(false);
	let decisionAsked = $state<string | null>(null);
	afterNavigate((nav) => (decisionAsked = chatDecision(nav)));
	$effect(() => {
		if (!mounted) return;
		const ref = mention(page.url, fleet);
		const draft = takeDraft(page.url, fleet);
		const decision = decisionAsked;
		decisionAsked = null;
		if (!ref && !draft && !decision) return;
		if (ref) composerBus.pending = ref;
		// On a phone, a task's Chat about this (from its slide-out) puts the On deck sheet away.
		if (ref && !wide) railOpen = false;
		if (draft) composerBus.draft = draft;
		if (decision) {
			openedDecisions.add(decision);
			composerBus.decision = decision;
		}
		const url = new URL(page.url);
		url.searchParams.delete('chat');
		url.searchParams.delete('draft');
		url.searchParams.delete('decision');
		replaceState(url, {});
	});

	// Narrow: the chat alone, the rail as a sheet. Wide: a docked rail, resizable, its width remembered.
	let wide = $state(true);
	let railOpen = $state(true);
	// The chat's "With you ›" (or the header's unseen count): On deck opens on that call;
	// its All hands card: On deck opens on that crew's work.
	$effect(() => {
		if ((calls.jump || calls.muster) && !railOpen) railOpen = true;
	});
	// Those calls are drawn On deck: with At sea showing, the column turns back to it.
	$effect(() => {
		if ((calls.jump || calls.muster) && untrack(() => column === 'sea')) column = 'deck';
	});

	onMount(() => {
		mounted = true;
		// With At sea on, the column with the ships starts on the right.
		homeLayout.load(atSea ? 'right' : 'left');
		if (savedColumn() === 'sea') column = 'sea';
		const mq = window.matchMedia('(min-width: 1024px)');
		const sync = () => {
			wide = mq.matches;
			railOpen = mq.matches;
		};
		sync();
		mq.addEventListener('change', sync);
		const disconnect = firstmateChat.connect();
		const stopInsights = railInsights.connect();
		return () => {
			mq.removeEventListener('change', sync);
			disconnect();
			stopInsights();
		};
	});
</script>

<svelte:head><title>Firstmate · Wheelhouse</title></svelte:head>

<!-- On deck docks left (the default) or right of the chat, as the captain set it. -->
<main class="flex min-h-0 flex-1 {homeLayout.side === 'left' ? 'flex-row-reverse' : ''}">
	<Chat
		token={data.sessionToken}
		{railOpen}
		{waiting}
		now={live.now}
		{pluginEntries}
		tasks={fleet?.tasks ?? []}
		projects={fleet?.projects ?? []}
		railSide={homeLayout.side}
		{thread}
		onPickThread={pickThread}
		onToggleRail={() => (railOpen = !railOpen)}
		onSwapRail={() => homeLayout.swap()}
		stream={shipTask ? { topic: shipTask.projectId, task: shipTask.id } : null}
		latest={LATEST}
		head={shipTask ? streamHead : undefined}
	/>
	{#if railOpen && wide}
		<ResizableRail
			storageKey="wheelhouse-rail-width"
			label="Resize the rail"
			defaultWidth={460}
			side={homeLayout.side}
			class="bg-panel"
		>
			{@render column_()}
		</ResizableRail>
	{/if}
</main>

{#if railOpen && !wide}
	<button
		class="fixed inset-0 z-40 bg-black/40"
		aria-label="Close tasks and decisions"
		onclick={() => (railOpen = false)}
	></button>
	<div class="fixed inset-y-0 right-0 z-50 w-[min(24rem,90vw)] border-l bg-panel shadow-xl">
		{@render column_(() => (railOpen = false))}
	</div>
{/if}

{#snippet streamHead()}
	{#if shipTask}<StreamHead task={shipTask} latest={LATEST} onBack={() => pickShip(null)} />{/if}
{/snippet}

<!-- The rail's column: On deck, or with At sea on, a toggle between it and the fleet at sea. -->
{#snippet column_(onClose?: () => void)}
	<RailColumn
		{atSea}
		bind:column
		ship={shipId}
		onPickShip={pickShip}
		tall={!wide}
		{tasks}
		projects={fleet?.projects ?? []}
		secondMates={fleet?.secondMates ?? []}
		now={live.now}
		{insights}
		{scope}
		{cards}
		{onClose}
		onChat={onClose}
	/>
{/snippet}
