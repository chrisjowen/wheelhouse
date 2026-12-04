<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { ArrowLeft, ExternalLink } from '@lucide/svelte';
	import { currentFleet, live } from '$lib/client/live.svelte';
	import { firstmateChat } from '$lib/client/chat.svelte';
	import { slots } from '$lib/client/slots.svelte';
	import { slotKey } from '$lib/plugins/keys';
	import { lineState } from '$lib/ondeck';
	import { FLAGSHIP_LIVERY, SHIP_BOX, liveryOf, shipOf, shipPaths, shipsOf } from '$lib/sea';
	import Chat from '$lib/components/firstmate/Chat.svelte';
	import CrewAvatar from '$lib/components/firstmate/CrewAvatar.svelte';
	import ResizableRail from '$lib/components/wh/ResizableRail.svelte';
	import Sea from '$lib/components/sea/Sea.svelte';
	import { FIRSTMATE, lookOf, poseOf } from '$lib/pirates';

	/**
	 * At sea (Settings → Experimental features): the fleet as ships around
	 * Firstmate's flagship (Sea.svelte), and beside it the Firstmate chat, the
	 * same chat as the home page's with everything it does. Picking a ship reads
	 * the chat as that task's stream (`?ship=<id>`, since `?task=` on any page is
	 * an old task link: lib/server/oldlinks.ts): its latest messages and cards,
	 * the rest a "Show earlier" away, what the captain sends from there
	 * sent in its thread, and its task page a click away. The flagship, or
	 * Back to Firstmate, reads the whole chat again. On a phone the sea sits
	 * above the chat.
	 */
	let { data } = $props();

	const LATEST = 6;
	const fleet = $derived(currentFleet());
	const tasks = $derived(fleet?.tasks ?? []);
	const ships = $derived(shipsOf(tasks));
	const picked = $derived(page.url.searchParams.get('ship'));
	const task = $derived(picked ? (tasks.find((t) => t.id === picked) ?? null) : null);
	const ship = $derived(task ? shipOf(task) : null);
	const stateOf = $derived(task ? lineState(task) : null);
	const pluginEntries = $derived(slots.entries(slotKey.fleet, data.slots, data.slotsAt));
	$effect(() => {
		void live.revision;
		slots.refresh(slotKey.fleet, data.slotsAt);
	});

	function pick(id: string) {
		const q = id === 'firstmate' ? '' : `?ship=${encodeURIComponent(id)}`;
		void goto(`/sea${q}`, { noScroll: true, keepFocus: true, replaceState: true });
	}

	let wide = $state(true);
	onMount(() => {
		const mq = window.matchMedia('(min-width: 1024px)');
		const sync = () => (wide = mq.matches);
		sync();
		mq.addEventListener('change', sync);
		const disconnect = firstmateChat.connect();
		return () => {
			mq.removeEventListener('change', sync);
			disconnect();
		};
	});
</script>

<svelte:head><title>At sea · Wheelhouse</title></svelte:head>

{#snippet streamHead()}
	<div class="stream-head" data-stream-head={task?.id ?? 'firstmate'}>
		{#if task}
			<span class="mini" aria-hidden="true"
				><svg viewBox={SHIP_BOX} shape-rendering="crispEdges" preserveAspectRatio="xMidYMax meet">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- our own paths and colours (lib/sea.ts) -->
					{@html shipPaths(liveryOf(task.projectId), ship?.flag ?? null)}</svg
				><CrewAvatar
					class="mini-crew"
					look={lookOf(task.id)}
					pose={stateOf ? poseOf(stateOf) : 'idle'}
				/></span
			>
			<span class="min-w-0 flex-1">
				<span class="block truncate font-title text-xl leading-tight">{task.shortTitle}</span>
				<span class="block truncate font-mono text-[11px] text-muted-foreground"
					>{task.projectId}{task.secondMate ? ` · ${task.secondMate.id}` : ''} · {stateOf?.label}
					· its latest {LATEST} first</span
				>
			</span>
			<a
				class="head-btn"
				href="/tasks/{encodeURIComponent(task.id)}"
				data-task-page
				title="Open the task’s own page: its passage, brief, report and preview"
				><ExternalLink class="size-3.5" aria-hidden="true" /><span class="max-sm:sr-only"
					>Task page</span
				></a
			>
			<button class="head-btn" onclick={() => pick('firstmate')} data-back-to-firstmate
				><ArrowLeft class="size-3.5" aria-hidden="true" /><span class="max-sm:sr-only"
					>Firstmate</span
				></button
			>
		{:else}
			<span class="mini" aria-hidden="true"
				><svg viewBox={SHIP_BOX} shape-rendering="crispEdges" preserveAspectRatio="xMidYMax meet">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- our own paths and colours (lib/sea.ts) -->
					{@html shipPaths(FLAGSHIP_LIVERY, 'gold')}</svg
				><CrewAvatar class="mini-crew" look={FIRSTMATE} pose="idle" /></span
			>
			<span class="min-w-0 flex-1">
				<span class="block truncate font-title text-xl leading-tight">The whole chat</span>
				<span class="block truncate text-xs text-muted-foreground"
					>Pick a ship for its own stream, or talk to Firstmate here: start a task, ask anything.</span
				>
			</span>
		{/if}
	</div>
{/snippet}

<main class="sea-page flex min-h-0 flex-1 max-lg:flex-col">
	<div class="relative min-h-0 min-w-0 flex-1 max-lg:h-[46dvh] max-lg:flex-none">
		<Sea {ships} selected={picked ?? 'firstmate'} onPick={pick} tall={!wide} />
	</div>
	{#if wide}
		<ResizableRail
			storageKey="wheelhouse-sea-chat-width"
			label="Resize the chat"
			defaultWidth={520}
			side="right"
			class="bg-panel"
		>
			{@render chat()}
		</ResizableRail>
	{:else}
		<div class="flex min-h-0 flex-1 flex-col border-t">{@render chat()}</div>
	{/if}
</main>

{#snippet chat()}
	{#key task?.id ?? 'firstmate'}
		<Chat
			token={data.sessionToken}
			now={live.now}
			{pluginEntries}
			{tasks}
			projects={fleet?.projects ?? []}
			stream={task ? { topic: task.projectId, task: task.id } : null}
			latest={LATEST}
			head={streamHead}
		/>
	{/key}
{/snippet}

<style>
	.stream-head {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--border);
		background: var(--panel);
	}
	.mini {
		position: relative;
		flex: none;
		width: 54px;
		height: 42px;
	}
	.mini svg {
		position: absolute;
		left: 0;
		bottom: 0;
		width: 54px;
		height: 41px;
	}
	.mini :global(.mini-crew) {
		position: absolute;
		left: 12px;
		bottom: 11px;
		width: 11px;
		height: 14px;
	}
	.head-btn {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 6px;
		padding: 5px 11px;
		border: 1px solid var(--border);
		border-radius: 99px;
		background: var(--card);
		font-size: 12.5px;
		white-space: nowrap;
		cursor: pointer;
	}
	.head-btn:hover {
		border-color: var(--muted-foreground);
	}
</style>
