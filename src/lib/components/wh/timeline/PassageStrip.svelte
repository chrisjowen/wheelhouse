<script lang="ts">
	/**
	 * A task's passage as a strip across the top of its Overview: every step
	 * named, with when it was reached, the one it is on in its state's colour
	 * (turning while the worker is at it), the next one named, and the current
	 * step's declared link (a release, a deployment) at the end. Picking a step
	 * brings its part of the timeline into view (`onstep`). Its steps share the
	 * width down to a narrow minimum; narrower than that, it scrolls sideways,
	 * keeps the step it is on in sight as the panel resizes, and fades the edge
	 * with more steps past it.
	 */
	import { Check, ExternalLink, X } from '@lucide/svelte';
	import { live } from '$lib/client/live.svelte';
	import { laterRun } from '$lib/changes';
	import { clock } from '$lib/format';
	import { pop } from '$lib/motion';
	import { underWay } from '$lib/taskpage';
	import type { TaskTimeline } from '$lib/tasktimeline';
	import type { PassageStep, TaskSummary } from '$lib/types';
	import { textClass, tone } from '../tone';

	let {
		task,
		stages,
		onstep
	}: {
		task: TaskSummary;
		/** The stages as the timeline reads them: when each was reached. */
		stages: TaskTimeline;
		onstep: (key: string) => void;
	} = $props();

	const reachedAt = $derived(new Map(stages.sections.map((s) => [s.step.key, s.at])));
	const t = $derived(tone(task));
	const run = $derived(laterRun(task));
	const working = $derived(task.busy && task.status !== 'landed');
	const steps = $derived(task.passage.steps);
	const next = $derived(steps.find((s) => s.state === 'upcoming')?.key ?? null);
	const reached = $derived(steps.filter((s) => s.state === 'done' || s.state === 'current').length);
	const total = $derived(steps.filter((s) => s.state !== 'skipped').length);
	const link = $derived(
		task.passage.link && task.passage.link.url !== task.preview?.url ? task.passage.link : null
	);

	/** What the step it is on is doing, in a word or two. */
	function nowWords(s: PassageStep): string | null {
		if (s.failed) return 'failed';
		if (task.status === 'landed') return null;
		if (working) {
			const u = underWay(reachedAt.get(s.key) ?? null, live.now);
			return u ? `working · ${u}` : 'working';
		}
		return t === 'you'
			? 'needs you'
			: t === 'firstmate'
				? 'with Firstmate'
				: t === 'trouble'
					? task.statusLabel.toLowerCase()
					: null;
	}

	let list = $state<HTMLElement>();
	/** Steps past either edge, out of sight: that edge fades. */
	let more = $state({ left: false, right: false });
	function edges() {
		if (!list) return;
		const left = list.scrollLeft > 1;
		const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
		if (left !== more.left || right !== more.right) more = { left, right };
	}
	/** Brings the step it is on into sight. */
	function showCurrent() {
		const el = list?.querySelector<HTMLElement>('[data-state="current"]');
		if (!list || !el) return edges();
		const box = list.getBoundingClientRect();
		const r = el.getBoundingClientRect();
		if (r.right > box.right) list.scrollLeft += r.right - box.right + 24;
		else if (r.left < box.left) list.scrollLeft -= box.left - r.left + 24;
		edges();
	}
	$effect(() => {
		void task.passage.current;
		void steps.length;
		showCurrent();
	});
	// The panel is resized (dragged wider, the page laid out again): keep the step in sight.
	$effect(() => {
		if (!list || typeof ResizeObserver === 'undefined') return;
		const watch = new ResizeObserver(() => showCurrent());
		watch.observe(list);
		return () => watch.disconnect();
	});
</script>

<div
	class="sticky top-0 z-20 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85"
	data-passage-strip
>
	<div class="flex items-center gap-3 px-4 pt-2.5 sm:px-5">
		<p class="section-label !m-0 shrink-0">
			Passage · {reached} of {total}{#if run}&nbsp;· run {run.n}{/if}
		</p>
		{#if link}
			<a
				href={link.url}
				target="_blank"
				rel="noreferrer"
				class="ml-auto inline-flex min-w-0 items-center gap-1 truncate text-xs text-sea hover:underline"
				>{link.label}<ExternalLink class="size-3 shrink-0" aria-hidden="true" /></a
			>
		{/if}
	</div>
	<ol
		bind:this={list}
		class="no-scrollbar flex items-start overflow-x-auto px-2 pt-2 pb-2.5 sm:px-3"
		class:fade-left={more.left}
		class:fade-right={more.right}
		aria-label="Passage: step {task.passage.current + 1} of {steps.length}"
		onscroll={edges}
		data-passage-more={more.left || more.right ? 'true' : undefined}
	>
		{#each steps as s, i (s.key)}
			{@const current = s.state === 'current'}
			{@const done = s.state === 'done' || (current && task.status === 'landed' && !s.failed)}
			{@const turning = current && working && !s.failed}
			{@const at = reachedAt.get(s.key) ?? null}
			{@const words = current ? nowWords(s) : null}
			<li class="flex min-w-[4.75rem] flex-1 items-start" data-step={s.key} data-state={s.state}>
				<button
					type="button"
					class="group flex min-w-0 flex-1 cursor-pointer flex-col items-center gap-1 rounded-md px-1 py-1 text-center hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent"
					disabled={s.state === 'upcoming' || s.state === 'skipped'}
					title={s.note ??
						(s.state === 'upcoming' ? 'Not reached yet' : `Show ${s.label} in the timeline`)}
					onclick={() => onstep(s.key)}
				>
					<span class="relative flex w-full items-center justify-center">
						{#if i > 0}<span
								class="absolute top-1/2 right-[calc(50%+0.875rem)] left-[-0.25rem] {s.state ===
									'done' || current
									? 'h-px bg-teal/60'
									: 'h-0 border-t border-dotted border-input'}"
								aria-hidden="true"
							></span>{/if}
						{#if i < steps.length - 1}<span
								class="absolute top-1/2 right-[-0.25rem] left-[calc(50%+0.875rem)] {s.state ===
								'done'
									? 'h-px bg-teal/60'
									: 'h-0 border-t border-dotted border-input'}"
								aria-hidden="true"
							></span>{/if}
						<span
							class="relative z-10 grid size-5 shrink-0 place-items-center rounded-full text-[0.65rem] font-medium {done
								? 'bg-teal text-on-accent'
								: s.failed || (current && t === 'trouble')
									? 'bg-danger text-white'
									: turning
										? 'border-2 border-teal/25 bg-card text-teal'
										: current
											? t === 'you'
												? 'bg-sea text-on-accent'
												: 'border-2 border-gold bg-card text-gold'
											: 'border border-dashed bg-background text-muted-foreground'}"
						>
							{#if turning}<span
									class="absolute -inset-0.5 rounded-full border-2 border-transparent border-t-teal motion-safe:animate-spin"
									aria-hidden="true"
								></span>{/if}
							{#key s.state}
								{#if done}<span class="grid place-items-center" in:pop
										><Check class="size-3" strokeWidth={3} aria-hidden="true" /></span
									>
								{:else if s.failed}<X class="size-3" aria-hidden="true" />
								{:else}{i + 1}{/if}
							{/key}
						</span>
					</span>
					<span
						class="max-w-full truncate text-[0.8rem] leading-tight {current
							? `font-semibold ${s.failed ? 'text-danger' : t === 'normal' || t === 'landed' ? 'text-foreground' : textClass[t]}`
							: s.state === 'done'
								? 'text-foreground/90'
								: s.state === 'skipped'
									? 'text-muted-foreground italic line-through'
									: 'text-muted-foreground'}">{s.label}</span
					>
					<span
						class="max-w-full truncate font-mono text-[0.68rem] leading-none tabular-nums {turning
							? 'wh-shimmer text-teal'
							: current && s.failed
								? 'text-danger'
								: 'text-muted-foreground'}"
						>{#if words}{words}{:else if at}{clock(
								at
							)}{:else if s.state === 'skipped'}skipped{:else if s.key === next}<span
								class="font-sans tracking-[0.12em] uppercase">next</span
							>{:else}&nbsp;{/if}</span
					>
				</button>
			</li>
		{/each}
	</ol>
</div>

<style>
	/* More steps past an edge: it fades out rather than cutting a step off. */
	.fade-right {
		mask-image: linear-gradient(to right, #000 calc(100% - 2.5rem), transparent);
	}
	.fade-left {
		mask-image: linear-gradient(to left, #000 calc(100% - 2.5rem), transparent);
	}
	.fade-left.fade-right {
		mask-image: linear-gradient(
			to right,
			transparent,
			#000 2.5rem,
			#000 calc(100% - 2.5rem),
			transparent
		);
	}
</style>
