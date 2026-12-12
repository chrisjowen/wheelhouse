<script lang="ts">
	/**
	 * One of a focused task's events in the Firstmate chat (lib/chat/taskevents.ts).
	 * What the captain can act on (a preview, a pull request, green checks, a
	 * merge, a blocker) is a card with the way to it: Open preview switches to
	 * the task's Live preview, a pull request opens on its forge and its
	 * Changes switch shows the files. A step of the work is one quiet line.
	 */
	import {
		CircleCheck,
		ExternalLink,
		GitMerge,
		GitPullRequest,
		MessageCircleQuestion,
		MonitorPlay,
		OctagonAlert,
		Play,
		CircleDot
	} from '@lucide/svelte';
	import { prName, type TaskEvent } from '$lib/chat/taskevents';

	let {
		event,
		time,
		onTab
	}: {
		event: TaskEvent;
		/** The event's time as the chat shows its messages'. */
		time: string;
		/** Switches the focused task to one of its tabs. */
		onTab?: (tab: string) => void;
	} = $props();

	const ICON = {
		started: Play,
		step: CircleDot,
		preview: MonitorPlay,
		pr: GitPullRequest,
		checks: CircleCheck,
		merged: GitMerge,
		blocked: OctagonAlert,
		asked: MessageCircleQuestion
	};
	const TONE: Record<TaskEvent['kind'], string> = {
		started: 'text-muted-foreground',
		step: 'text-muted-foreground',
		preview: 'text-sea',
		pr: 'text-sea',
		checks: 'text-teal',
		merged: 'text-teal',
		blocked: 'text-danger',
		asked: 'text-gold'
	};
	const ACCENT: Record<TaskEvent['kind'], string> = {
		started: 'border-l-border',
		step: 'border-l-border',
		preview: 'border-l-sea',
		pr: 'border-l-sea',
		checks: 'border-l-teal',
		merged: 'border-l-teal',
		blocked: 'border-l-danger',
		asked: 'border-l-gold'
	};
	const quiet = $derived(
		event.kind === 'step' || event.kind === 'started' || event.kind === 'asked'
	);
	const Icon = $derived(ICON[event.kind]);
</script>

{#if quiet}
	<p
		class="flex max-w-[min(100%,40rem)] items-baseline gap-2 text-xs text-muted-foreground"
		data-task-event={event.kind}
	>
		<Icon class="size-3.5 shrink-0 self-center" aria-hidden="true" />
		<span class="shrink-0 font-semibold text-foreground/80">{event.title}</span>
		{#if event.text}<span class="min-w-0 truncate" title={event.text}>{event.text}</span>{/if}
		<time class="ml-auto shrink-0 font-mono tabular-nums" datetime={event.at}>{time}</time>
	</p>
{:else}
	<section
		class="flex w-full max-w-[min(100%,40rem)] flex-col gap-1.5 rounded-lg border border-l-[3px] bg-card/70 px-4 py-2.5 sm:px-5 {ACCENT[
			event.kind
		]}"
		aria-label={event.title}
		data-task-event={event.kind}
	>
		<header class="flex items-center gap-2 text-sm">
			<Icon class="size-4 shrink-0 {TONE[event.kind]}" aria-hidden="true" />
			<span class="font-semibold">{event.title}</span>
			<time
				class="ml-auto shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
				datetime={event.at}>{time}</time
			>
		</header>
		{#if event.text}<p class="text-sm text-muted-foreground">{event.text}</p>{/if}
		{#if event.url || event.kind === 'blocked'}
			<div class="flex flex-wrap items-center gap-2 pt-0.5">
				{#if event.kind === 'preview'}
					{#if onTab}<button
							type="button"
							class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background hover:opacity-90"
							onclick={() => onTab('preview')}
							data-event-action="preview"
							><MonitorPlay class="size-4" aria-hidden="true" />Open preview</button
						>{/if}
					<a
						class="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
						href={event.url}
						target="_blank"
						rel="noreferrer">In a new tab<ExternalLink class="size-3" aria-hidden="true" /></a
					>
				{:else if event.url && (event.kind === 'pr' || event.kind === 'checks' || event.kind === 'merged')}
					<a
						class="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm font-medium hover:bg-muted"
						href={event.url}
						target="_blank"
						rel="noreferrer"
						data-event-action="pr"
						>{prName(event.url)}<ExternalLink class="size-3.5" aria-hidden="true" /></a
					>
					{#if onTab && event.kind !== 'merged'}<button
							type="button"
							class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
							onclick={() => onTab('changes')}
							data-event-action="changes">See the changes</button
						>{/if}
				{:else if event.kind === 'blocked' && onTab}
					<button
						type="button"
						class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
						onclick={() => onTab('timeline')}
						data-event-action="timeline">Open its timeline</button
					>
				{/if}
			</div>
		{/if}
	</section>
{/if}
