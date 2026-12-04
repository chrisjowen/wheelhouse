<script lang="ts">
	import { ArrowLeft, ExternalLink } from '@lucide/svelte';
	import CrewAvatar from '$lib/components/firstmate/CrewAvatar.svelte';
	import { lineState } from '$lib/ondeck';
	import { lookOf, poseOf } from '$lib/pirates';
	import { SHIP_BOX, liveryOf, shipOf, shipPaths } from '$lib/sea';
	import type { TaskSummary } from '$lib/types';

	/**
	 * A task's stream's heading in the Firstmate chat (At sea): its ship and
	 * crewmember as the sea draws them, its name, project and state, the way to
	 * its own page, and back to the whole chat.
	 */
	let {
		task,
		latest,
		onBack
	}: {
		task: TaskSummary;
		/** How many of its latest messages the stream shows first. */
		latest: number;
		onBack: () => void;
	} = $props();

	const state = $derived(lineState(task));
	const flag = $derived(shipOf(task)?.flag ?? null);
</script>

<div class="stream-head" data-stream-head={task.id}>
	<span class="mini" aria-hidden="true"
		><svg viewBox={SHIP_BOX} shape-rendering="crispEdges" preserveAspectRatio="xMidYMax meet">
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- our own paths and colours (lib/sea.ts) -->
			{@html shipPaths(liveryOf(task.projectId), flag)}</svg
		><CrewAvatar class="mini-crew" look={lookOf(task.id)} pose={poseOf(state)} /></span
	>
	<span class="min-w-0 flex-1">
		<span class="block truncate font-title text-xl leading-tight">{task.shortTitle}</span>
		<span class="block truncate font-mono text-[11px] text-muted-foreground"
			>{task.projectId}{task.secondMate ? ` · ${task.secondMate.id}` : ''} · {state.label} · its latest
			{latest} first</span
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
	<button
		class="head-btn"
		onclick={onBack}
		data-back-to-firstmate
		title="Back to the whole chat"
		aria-label="Back to the whole chat"
		><ArrowLeft class="size-3.5" aria-hidden="true" /><span class="max-sm:sr-only">Whole chat</span
		></button
	>
</div>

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
