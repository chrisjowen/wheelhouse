<script lang="ts">
	/**
	 * The task rail folded to a strip while a task is focused (Settings →
	 * Layout's icon strip): every task in play as its state icon over its
	 * passage's small track, under the rail's own groups with their counts
	 * (Needs you, Under way; Landed today and Queued folded into the full
	 * rail). Its name is on hover; selecting one focuses it (`onFocus`), a call
	 * about no task brings the call into view (`onCall`), and the button on top
	 * slides the whole rail out over the page (`onExpand`).
	 */
	import { PanelLeftOpen, PanelRightOpen } from '@lucide/svelte';
	import type { InboxCard } from '$lib/inbox';
	import { DECISION_STATE } from '$lib/ondeck';
	import { segments, type FlagTone, type RailEntry, type TaskRail } from '$lib/taskrail';
	import StateIcon from './StateIcon.svelte';

	let {
		rail,
		focused = null,
		onFocus,
		onCall,
		onExpand,
		side = 'left'
	}: {
		rail: TaskRail;
		focused?: string | null;
		onFocus: (taskId: string) => void;
		onCall: (card: InboxCard) => void;
		onExpand: () => void;
		side?: 'left' | 'right';
	} = $props();

	const NOW: Record<FlagTone, string> = {
		danger: 'bg-danger',
		call: 'bg-gold',
		warning: 'bg-warning',
		busy: 'bg-working seg-live',
		muted: 'bg-muted-foreground/60',
		success: 'bg-teal',
		quiet: 'bg-muted-foreground/40'
	};
	const groups = $derived(
		[
			{ label: 'Needs you', entries: rail.needs as RailEntry[] },
			{ label: 'Under way', entries: rail.under as RailEntry[] }
		].filter((g) => g.entries.length)
	);
	const later = $derived(rail.landed.length + rail.queued.length);
</script>

<nav class="flex h-full min-h-0 flex-col items-center" aria-label="Tasks" data-task-strip>
	<button
		type="button"
		class="mt-3 mb-1 grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
		aria-label="Show every task"
		title="Show every task: the rail slides out over the page"
		onclick={onExpand}
		data-strip-expand
		>{#if side === 'left'}<PanelLeftOpen class="size-4" />{:else}<PanelRightOpen
				class="size-4"
			/>{/if}</button
	>
	<div class="no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center overflow-y-auto pb-3">
		{#each groups as g (g.label)}
			<span
				class="mt-2 mb-0.5 text-[0.65rem] font-semibold text-muted-foreground tabular-nums"
				title="{g.entries.length} {g.label.toLowerCase()}"
				aria-label="{g.label}: {g.entries.length}">{g.entries.length}</span
			>
			{#each g.entries as e (e.key)}
				{#if e.kind === 'call'}
					<button
						type="button"
						class="strip-mark"
						title="{e.card.title || e.card.question} (your call)"
						aria-label="{e.card.title || e.card.question}: your call"
						onclick={() => onCall(e.card)}
						data-strip-card={e.key}
					>
						<StateIcon state={DECISION_STATE} class="size-[1.15rem]" />
						<span class="h-[3px] w-8 rounded-full bg-gold" aria-hidden="true"></span>
					</button>
				{:else}
					{@const segs = segments(e.task)}
					<button
						type="button"
						class="strip-mark"
						aria-current={focused === e.task.id ? 'true' : undefined}
						title="{e.task.shortTitle} · {e.flag.label}"
						aria-label="{e.task.shortTitle}: {e.flag.label}"
						onclick={() => onFocus(e.task.id)}
						data-strip-card={e.key}
					>
						<StateIcon state={e.state} class="size-[1.15rem]" />
						<span class="flex w-8 gap-[2px]" aria-hidden="true">
							{#each segs as s (s.key)}
								<span
									class="h-[3px] min-w-0 flex-1 rounded-full {s.state === 'done'
										? 'bg-teal/70'
										: s.state === 'now'
											? NOW[e.flag.tone]
											: 'bg-border'}"
								></span>
							{/each}
						</span>
					</button>
				{/if}
			{/each}
		{/each}
		{#if later}
			<button
				type="button"
				class="mt-2 cursor-pointer rounded px-1 text-[0.65rem] text-muted-foreground tabular-nums hover:text-foreground"
				title="{rail.landed.length} landed today, {rail.queued.length} queued: show every task"
				onclick={onExpand}>+{later}</button
			>
		{/if}
	</div>
</nav>

<style>
	.strip-mark {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.35rem;
		width: 3rem;
		padding: 0.55rem 0 0.5rem;
		border-radius: 0.5rem;
		cursor: pointer;
		flex-shrink: 0;
	}
	.strip-mark:hover {
		background: var(--muted);
	}
	.strip-mark:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	.strip-mark[aria-current='true'] {
		background: color-mix(in oklab, var(--gold), transparent 88%);
	}
	.strip-mark[aria-current='true']::before {
		content: '';
		position: absolute;
		left: -0.5rem;
		top: 0.4rem;
		bottom: 0.4rem;
		width: 3px;
		border-radius: 2px;
		background: var(--gold);
	}
</style>
