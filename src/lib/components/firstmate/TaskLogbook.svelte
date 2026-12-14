<script lang="ts">
	/**
	 * The focused task's Overview, its panel's first tab (on a narrow screen,
	 * its Passage tab): what it is doing now and for how long, what waits on
	 * someone, its pull request, preview, checks and time at a glance, then its
	 * passage, each stage with the latest of what happened in it
	 * (lib/tasklogbook.ts), the one under way turning while the worker is busy
	 * and each ticking off as it is done, and the next one named. An entry opens
	 * the view that shows it best (`onTab`). `tabbed` (a narrow screen, where it
	 * is a tab beside the views under the task's line) it pads to the page's
	 * gutter.
	 */
	import { Check, Compass, ExternalLink, LoaderCircle, MonitorPlay } from '@lucide/svelte';
	import { live } from '$lib/client/live.svelte';
	import { crewReads } from '$lib/client/crewstructure.svelte';
	import { crewModel, hasCrew } from '$lib/crewstructure';
	import { previewChecks } from '$lib/client/previewchecks.svelte';
	import { pullRequests } from '$lib/client/pullrequests';
	import { nowLine } from '$lib/card';
	import { checksLine, showsChecks } from '$lib/checks';
	import { ago, clock } from '$lib/format';
	import { etaLine } from '$lib/insights';
	import { pop } from '$lib/motion';
	import { awaitingReview } from '$lib/review';
	import { stageLines, underWay } from '$lib/tasklogbook';
	import { prState, type TaskTab } from '$lib/taskpage';
	import { taskTimeline } from '$lib/tasktimeline';
	import type { PassageStep, TaskDetail, TaskSummary } from '$lib/types';
	import LinkedText from '$lib/components/wh/LinkedText.svelte';
	import { textClass, tone } from '$lib/components/wh/tone';

	let {
		task,
		detail,
		tabs,
		tabbed = false,
		onTab
	}: {
		task: TaskSummary;
		/** The task's evidence, once read: its history, conversation and checks. */
		detail: TaskDetail | null;
		/** The task's views, as the focus has them. */
		tabs: TaskTab[];
		tabbed?: boolean;
		onTab: (tab: string) => void;
	} = $props();

	const tl = $derived(
		taskTimeline({
			steps: task.passage.steps,
			history: detail?.timeline.available ? detail.timeline.value : [],
			talk: detail?.build.conversation.available ? detail.build.conversation.value : null,
			shots: detail?.evidence.screenshots.available ? detail.evidence.screenshots.value : [],
			validations: detail?.validations ?? [],
			runs: task.runs?.runs ?? [],
			preview: task.preview ? { url: task.preview.url, at: task.preview.reportedAt } : null
		})
	);
	const reached = $derived(tl.sections.filter((s) => s.step.state !== 'skipped').length);
	const total = $derived(task.passage.steps.filter((s) => s.state !== 'skipped').length);
	const t = $derived(tone(task));
	const now = $derived(nowLine(task, null, live.now));
	const current = $derived(tl.sections.find((s) => s.step.state === 'current') ?? null);
	/** The worker is at it: the current stage turns, its words shimmer and its time runs. */
	const working = $derived(task.busy && task.status !== 'landed' && !current?.step.failed);
	const next = $derived(tl.upcoming[0] ?? null);

	const prLink = $derived(task.pr ? pullRequests.review(task.projectId, task.pr) : null);
	const pr = $derived(detail?.evidence.pr.available ? detail.evidence.pr.value : null);
	const checks = $derived(showsChecks(task) ? task.pipeline : null);
	const eta = $derived(task.eta && !task.eta.openEnded ? etaLine(task.eta) : null);
	// The helpers the worker brought in, when it did: one line, and the way to their lanes.
	$effect(() => crewReads.watch(task.id));
	const crew = $derived.by(() => {
		const r = crewReads.reports[task.id];
		return hasCrew(r?.fold) ? r!.fold : null;
	});
	/** What waits on someone, as the overview says it; a decision of the captain's is answered in the chat. */
	const waits = $derived.by(() => {
		const a = task.attention;
		if (!a) return null;
		const title =
			a.owner === 'firstmate'
				? 'Waiting on Firstmate'
				: a.owner === 'reviewers'
					? 'Waiting on reviewers'
					: a.kind === 'review'
						? a.approved
							? 'Ready for you to merge'
							: 'Ready for your review'
						: 'Your decision is needed';
		return { title, text: a.text, owner: a.owner, decision: a.kind === 'decision' };
	});

	const DOT: Record<string, string> = {
		done: 'border-teal bg-teal text-on-accent',
		current: 'border-gold bg-card',
		upcoming: 'border-border bg-card',
		skipped: 'border-dashed border-border bg-card'
	};
</script>

{#snippet stepRow(step: PassageStep, at: string | null, last: boolean)}
	{@const turning = step.state === 'current' && working}
	<span
		class="relative z-10 mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full border-2 {step.failed
			? 'border-danger bg-card'
			: turning
				? 'border-teal/30 bg-card'
				: DOT[step.state]}"
		aria-hidden="true"
	>
		{#key step.state}
			{#if step.state === 'done'}<span class="grid place-items-center" in:pop
					><Check class="size-3" strokeWidth={3} /></span
				>{:else if turning}<span
					class="absolute -inset-0.5 rounded-full border-2 border-transparent border-t-teal motion-safe:animate-spin"
					data-turning
				></span><span class="size-1.5 rounded-full bg-teal"
				></span>{:else if step.state === 'current'}<span
					class="size-1.5 rounded-full {step.failed ? 'bg-danger' : 'bg-gold'}"
				></span>{/if}
		{/key}
	</span>
	<span class="flex min-w-0 flex-1 items-baseline gap-2">
		<span
			class="min-w-0 flex-1 truncate {step.state === 'current'
				? 'font-semibold text-foreground'
				: step.state === 'done'
					? 'font-medium text-foreground/90'
					: 'text-muted-foreground'}"
			>{step.label}{#if turning}<span class="wh-shimmer ml-2 text-xs font-normal text-teal"
					>working{#if underWay(at, live.now)}&nbsp;· {underWay(at, live.now)}{/if}</span
				>{:else if step.state === 'current' && step.failed}<span
					class="ml-2 text-xs font-normal text-danger">failed</span
				>{:else if step.state === 'upcoming' && step.key === next?.key}<span
					class="ml-2 text-[0.65rem] font-medium tracking-[0.12em] text-muted-foreground uppercase"
					>next</span
				>{:else if step.state === 'skipped'}<span class="font-normal"> · skipped</span>{/if}</span
		>
		{#if at}<span class="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
				>{clock(at)}</span
			>{/if}
	</span>
	{#if !last}<span
			class="absolute top-6 bottom-0 left-[0.5625rem] w-px {step.state === 'done'
				? 'bg-teal/50'
				: 'bg-border'}"
			aria-hidden="true"
		></span>{/if}
{/snippet}

<aside class="flex h-full min-h-0 flex-col bg-panel" aria-label="Overview" data-logbook>
	<div
		class="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-8 {tabbed ? 'sm:px-6' : ''}"
	>
		<!-- Now: its state, and what it is doing as it does it. -->
		<div class="flex items-start gap-2.5" data-overview-now={working ? 'working' : 'still'}>
			<span class="relative mt-1.5 grid size-2.5 shrink-0 place-items-center" aria-hidden="true">
				{#if working}<span
						class="absolute inset-0 rounded-full bg-teal opacity-50 motion-safe:animate-ping"
					></span>{/if}
				<span
					class="size-2 rounded-full {working
						? 'bg-teal'
						: t === 'normal'
							? 'bg-muted-foreground/60'
							: t === 'you'
								? 'bg-sea'
								: t === 'trouble'
									? 'bg-danger'
									: t === 'landed'
										? 'bg-success'
										: 'bg-warning'}"
				></span>
			</span>
			<div class="min-w-0 flex-1 text-sm">
				<p class="font-semibold {t === 'normal' ? 'text-foreground' : textClass[t]}">
					{task.statusLabel}{#if working && current}<span
							class="ml-1.5 font-normal text-muted-foreground"
							>· {current.step.label.toLowerCase()}{#if underWay(current.at, live.now)}, for {underWay(
									current.at,
									live.now
								)}{/if}</span
						>{/if}
				</p>
				{#if now && !task.attention}
					<p class="mt-0.5 line-clamp-2 leading-snug text-foreground/80" title={now.text}>
						<LinkedText text={now.text} />{#if now.at}<span class="text-muted-foreground">
								· {ago(now.at, live.now)}</span
							>{/if}
					</p>
				{/if}
			</div>
		</div>

		{#if waits}
			<div
				class="mt-3 rounded-lg border px-3 py-2.5 {waits.owner === 'captain'
					? 'border-gold/50 bg-gold/5'
					: waits.owner === 'reviewers'
						? 'bg-muted/50'
						: 'border-warning/40 bg-warning/5'}"
				data-logbook-waits={waits.owner}
			>
				<p
					class="text-sm font-semibold {waits.owner === 'captain'
						? 'text-gold'
						: waits.owner === 'reviewers'
							? 'text-foreground'
							: 'text-warning'}"
				>
					{waits.title}
				</p>
				<p class="mt-0.5 line-clamp-4 text-sm leading-snug whitespace-pre-line">
					<LinkedText text={waits.text} />
				</p>
				{#if waits.decision && waits.owner === 'captain'}
					<p class="mt-1.5 text-xs text-muted-foreground">
						Answer it in the chat: Firstmate passes your word to the crew.
					</p>
				{/if}
				{#if awaitingReview(task) && prLink}
					<a
						href={prLink.href}
						target={prLink.external ? '_blank' : undefined}
						rel={prLink.external ? 'noreferrer' : undefined}
						class="mt-2 inline-flex h-7 items-center gap-1.5 rounded-md bg-gold px-2.5 text-sm font-semibold text-on-accent hover:bg-gold/90"
						data-logbook-review><Compass class="size-3.5" aria-hidden="true" />Review</a
					>
				{/if}
			</div>
		{/if}

		<!-- At a glance: where its pull request, preview, checks and time stand. -->
		<dl
			class="mt-3 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-y py-2.5 text-sm"
			data-overview-glance
		>
			<dt class="text-muted-foreground">Pull request</dt>
			<dd class="min-w-0 truncate">
				{#if task.pr && prLink}<a
						href={prLink.href}
						target={prLink.external ? '_blank' : undefined}
						rel={prLink.external ? 'noreferrer' : undefined}
						class="inline-flex items-center gap-1 text-sea hover:underline"
						>{task.pr.number ? `#${task.pr.number}` : 'Open'}{#if prLink.external}<ExternalLink
								class="size-3"
								aria-hidden="true"
							/>{/if}</a
					>{#if pr}<span class="text-muted-foreground"> · {prState(pr.state, pr.draft)}</span>{/if}
				{:else}<span class="text-muted-foreground">None yet</span>{/if}
			</dd>
			<dt class="text-muted-foreground">Preview</dt>
			<dd class="min-w-0 truncate">
				{#if task.preview && previewChecks.stopped(task.id)}<span
						class="text-muted-foreground"
						data-preview-stopped>Stopped</span
					>
				{:else if task.preview}<button
						type="button"
						class="inline-flex cursor-pointer items-center gap-1 text-sea hover:underline"
						onclick={() => onTab('preview')}
						><MonitorPlay class="size-3.5" aria-hidden="true" />Open the live preview</button
					><span class="text-muted-foreground"> · {ago(task.preview.reportedAt, live.now)}</span>
				{:else}<span class="text-muted-foreground">None reported</span>{/if}
			</dd>
			{#if checks}
				{@const running = checks.outcome === 'running'}
				<dt class="text-muted-foreground">Checks</dt>
				<dd class="min-w-0" data-overview-checks={checks.outcome}>
					<button
						type="button"
						class="flex max-w-full cursor-pointer items-center gap-1.5 text-left hover:underline {checks.outcome ===
						'failed'
							? 'text-danger'
							: checks.outcome === 'passed'
								? 'text-success'
								: ''}"
						onclick={() => onTab('timeline')}
						>{#if running}<LoaderCircle
								class="size-3.5 shrink-0 text-teal {task.busy ? 'motion-safe:animate-spin' : ''}"
								aria-hidden="true"
							/>{:else if checks.outcome === 'passed'}<Check
								class="size-3.5 shrink-0"
								aria-hidden="true"
							/>{/if}<span class="truncate {running && task.busy ? 'wh-shimmer' : ''}"
							>{checksLine(checks, live.now)}</span
						></button
					>
				</dd>
			{/if}
			{#if crew}
				<dt class="text-muted-foreground">Crew</dt>
				<dd class="min-w-0 truncate" data-overview-crew>
					{`${crew.stats.agents} agents${crew.stats.working ? `, ${crew.stats.working} working` : ''}${crewModel(crew.crew) ? ` · ${crewModel(crew.crew)}` : ''} · `}<button
						type="button"
						class="cursor-pointer text-sea hover:underline"
						onclick={() => onTab('timeline')}>see the lanes</button
					>
				</dd>
			{/if}
			{#if eta}
				<dt class="text-muted-foreground">Time</dt>
				<dd class="min-w-0 truncate {eta.tone === 'warning' ? 'text-warning' : ''}">
					{eta.text}
				</dd>
			{/if}
		</dl>

		<h3 class="section-label mt-4 mb-2.5">Passage · {reached} of {total}</h3>
		<ol class="text-sm" data-logbook-passage>
			{#each tl.sections as s, n (s.step.key)}
				{@const { lines, earlier } = stageLines(s.items)}
				{@const last = n === tl.sections.length - 1 && !tl.upcoming.length}
				<li class="relative pb-3" data-logbook-step={s.step.key} data-state={s.step.state}>
					<div class="flex items-start gap-3">{@render stepRow(s.step, s.at, last)}</div>
					{#if earlier || lines.length}
						<ul class="mt-1 ml-7.5 space-y-0.5">
							{#if earlier}
								<li>
									<button
										type="button"
										class="cursor-pointer text-xs text-muted-foreground hover:text-foreground hover:underline"
										onclick={() => onTab('timeline')}>{earlier} earlier · the whole timeline</button
									>
								</li>
							{/if}
							{#each lines as l, i (i)}
								<li class="flex gap-2.5 leading-snug">
									<span
										class="w-10 shrink-0 pt-px font-mono text-xs text-muted-foreground tabular-nums"
										>{clock(l.at)}</span
									>
									{#if l.open && tabs.some((t) => t.id === l.open)}
										<button
											type="button"
											class="min-w-0 flex-1 cursor-pointer text-left text-foreground/85 hover:text-foreground hover:underline"
											title="Open {tabs.find((t) => t.id === l.open)?.label}"
											onclick={() => onTab(l.open!)}
											><span class="line-clamp-2">{l.text}</span></button
										>
									{:else}
										<span class="line-clamp-2 min-w-0 flex-1 text-foreground/85">{l.text}</span>
									{/if}
								</li>
							{/each}
						</ul>
					{:else if s.step.state === 'current' && !detail}
						<p class="mt-1 ml-7.5 text-xs text-muted-foreground" role="status">
							<span class="wh-shimmer">Reading its log…</span>
						</p>
					{/if}
				</li>
			{/each}
			{#each tl.upcoming as step, n (step.key)}
				<li class="relative pb-3" data-logbook-step={step.key} data-state="upcoming">
					<div class="flex items-start gap-3">
						{@render stepRow(step, null, n === tl.upcoming.length - 1)}
					</div>
				</li>
			{/each}
		</ol>
	</div>
</aside>
