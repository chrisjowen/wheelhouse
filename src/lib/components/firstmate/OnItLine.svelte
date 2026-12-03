<script lang="ts">
	/**
	 * What Firstmate is on, as one light line above the message box: how much
	 * is under way, waiting on the captain, stuck and queued. It opens to the
	 * work under way, a line each, the stuck first (lib/chat/onit.ts).
	 */
	import { ChevronRight } from '@lucide/svelte';
	import { onIt } from '$lib/chat/onit';
	import type { TaskSummary } from '$lib/types';

	const SHOWN = 5;

	let { tasks, now }: { tasks: TaskSummary[]; now: number } = $props();

	let open = $state(false);
	const on = $derived(onIt(tasks, now));
	const trouble = (t: TaskSummary) =>
		t.status === 'blocked' ||
		t.status === 'failed' ||
		t.status === 'lost' ||
		t.status === 'unknown';
</script>

<div class="mb-1.5 text-xs text-muted-foreground" data-onit>
	<button
		type="button"
		class="-ml-2 flex max-w-full cursor-pointer items-center gap-2 rounded-full px-2 py-0.5 hover:bg-muted hover:text-foreground disabled:cursor-default disabled:hover:bg-transparent"
		aria-expanded={open}
		disabled={!on.tasks.length}
		onclick={() => (open = !open)}
	>
		<span
			class="size-1.5 shrink-0 rounded-full {on.stuck
				? 'bg-danger'
				: on.working
					? 'animate-pulse bg-success'
					: 'bg-muted-foreground/50'}"
			aria-hidden="true"
		></span>
		<span class="truncate" data-onit-line>{on.line}</span>
		{#if on.tasks.length}<ChevronRight
				class="size-3.5 shrink-0 transition-transform {open ? 'rotate-90' : ''}"
				aria-hidden="true"
			/>{/if}
	</button>
	{#if open}
		<ul class="mt-1 mb-1 space-y-0.5 border-l pl-3" data-onit-list>
			{#each on.tasks.slice(0, SHOWN) as t (t.id)}
				<li class="flex min-w-0 items-baseline gap-1.5">
					<a
						href="/tasks/{encodeURIComponent(t.id)}"
						class="shrink-0 font-medium text-foreground hover:underline">{t.shortTitle}</a
					>
					<span class="shrink-0 {trouble(t) ? 'text-danger' : ''}">· {t.statusLabel}</span>
					{#if t.summary}<span class="truncate">· {t.summary}</span>{/if}
				</li>
			{/each}
			{#if on.tasks.length > SHOWN}
				<li>
					<a href="/harbour" class="text-sea hover:underline"
						>{on.tasks.length - SHOWN} more in the Harbour</a
					>
				</li>
			{/if}
		</ul>
	{/if}
</div>
