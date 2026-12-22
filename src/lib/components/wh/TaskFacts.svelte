<script lang="ts">
	/**
	 * A task's key facts, in its Overview beside the timeline (above it when
	 * the view is narrow): what it is doing now and for how long, what waits on
	 * someone (with the way to review), its decision box, then at a glance its
	 * pull request, preview, checks, crew, time, report, worker and when it was
	 * last checked; then, folded while narrow, the review evidence while it
	 * waits on review, its picture, its actions and where its time went
	 * (`time`). `onjump` brings the Checks, the crew's lanes or the live
	 * console into view in the timeline.
	 */
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import {
		ChevronDown,
		Compass,
		ExternalLink,
		Images,
		ListTree,
		LoaderCircle,
		Check,
		MessageSquare,
		MonitorPlay,
		Timer
	} from '@lucide/svelte';
	import { currentFleet, live } from '$lib/client/live.svelte';
	import { inbox } from '$lib/client/inbox.svelte';
	import { previewChecks } from '$lib/client/previewchecks.svelte';
	import { pullRequests } from '$lib/client/pullrequests';
	import { documents } from '$lib/client/documents.svelte';
	import { agentLine, nowLine, pictureFor, type ConsoleSample } from '$lib/card';
	import { checksLine, showsChecks } from '$lib/checks';
	import { crewModel, hasCrew, type CrewReport } from '$lib/crewstructure';
	import { docHref } from '$lib/docpath';
	import { ago } from '$lib/format';
	import { duration, etaLine } from '$lib/insights';
	import { plainStatus } from '$lib/plain';
	import { awaitingReview, shotsText } from '$lib/review';
	import { prState, underWay } from '$lib/taskpage';
	import type { TaskDetail, TaskSummary } from '$lib/types';
	import DocChip from './docs/DocChip.svelte';
	import DocMentions from './DocMentions.svelte';
	import LinkedText from './LinkedText.svelte';
	import RawDetails from './RawDetails.svelte';
	import ReviewPanel from './ReviewPanel.svelte';
	import TaskDecisions from './inbox/TaskDecisions.svelte';
	import TaskPicture from './TaskPicture.svelte';
	import WhereBadge from './mates/WhereBadge.svelte';
	import { Button } from '$lib/components/ui/button';
	import { textClass, tone } from './tone';

	let {
		task,
		detail,
		crew = null,
		consoleSample = null,
		currentAt = null,
		onpreview,
		onjump,
		time
	}: {
		task: TaskSummary;
		detail: TaskDetail | null;
		crew?: CrewReport | null;
		consoleSample?: ConsoleSample | null;
		/** When the step it is on was reached. */
		currentAt?: string | null;
		onpreview: (from: HTMLElement) => void;
		onjump: (what: 'checks' | 'crew' | 'now') => void;
		/** Where its time went (TaskView's time panel), when there is anything to show. */
		time?: Snippet;
	} = $props();

	const t = $derived(tone(task));
	const now = $derived(nowLine(task, consoleSample, live.now));
	const ev = $derived(detail?.evidence ?? null);
	const shots = $derived(ev?.screenshots.available ? ev.screenshots.value : []);
	const working = $derived(task.busy && task.status !== 'landed');
	const step = $derived(task.passage.steps[task.passage.current] ?? null);
	const prLink = $derived(task.pr ? pullRequests.review(task.projectId, task.pr) : null);
	const pr = $derived(ev?.pr.available ? ev.pr.value : null);
	const checks = $derived(showsChecks(task) ? task.pipeline : null);
	const eta = $derived(task.eta && !task.eta.openEnded ? etaLine(task.eta) : null);
	const crewFold = $derived(hasCrew(crew?.fold) ? crew!.fold : null);
	const picture = $derived(pictureFor(task, !previewChecks.stopped(task.id)));
	const record = $derived(
		task.hasReport || task.thumb.kind === 'report' ? documents.recordFor(task.id) : null
	);
	const reportFile = $derived(
		task.thumb.kind === 'report'
			? task.thumb.path
			: ev?.report.available
				? ev.report.value.path
				: null
	);
	const reviewing = $derived(awaitingReview(task));
	/** A decision with its own box (TaskDecisions) is not said twice. */
	const waits = $derived.by(() => {
		const a = task.attention;
		if (!a || (a.kind === 'decision' && inbox.hasDecision(task.id, page.data.inbox))) return null;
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

	let evidenceOpen = $state(false);
	let moreOpen = $state(false);
	let pictureBox = $state<HTMLElement>();
</script>

{#snippet fold(
	title: string,
	hint: string,
	Icon: typeof Images,
	open: boolean,
	flip: () => void,
	body: Snippet
)}
	<!-- Folded while the view is narrow; beside the timeline it shows as it is. -->
	<button
		type="button"
		class="mt-3 flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg border bg-card px-3 text-left text-sm @2xl:hidden"
		aria-expanded={open}
		onclick={flip}
		><Icon class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span
			class="min-w-0 flex-1 truncate"
			><span class="font-medium">{title}</span>{#if hint}<span class="text-muted-foreground"
					>{` · ${hint}`}</span
				>{/if}</span
		><ChevronDown
			class="size-4 shrink-0 text-muted-foreground transition-transform {open ? 'rotate-180' : ''}"
			aria-hidden="true"
		/></button
	>
	<div class={open ? '' : 'hidden @2xl:block'}>{@render body()}</div>
{/snippet}

<div class="px-4 pt-3.5 pb-5 text-sm sm:px-5">
	<!-- Now: its state, and what it is doing as it does it. -->
	<div class="flex items-start gap-2.5" data-facts-now={working ? 'working' : 'still'}>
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
		<div class="min-w-0 flex-1">
			<p class="font-semibold {t === 'normal' ? 'text-foreground' : textClass[t]}">
				{task.statusLabel}{#if working && step}<span
						class="ml-1.5 font-normal text-muted-foreground"
						>· {step.label.toLowerCase()}{#if underWay(currentAt, live.now)}, for {underWay(
								currentAt,
								live.now
							)}{/if}</span
					>{/if}
			</p>
			{#if task.status === 'lost' && task.summary}
				<p class="mt-0.5 leading-snug text-foreground/85"><LinkedText text={task.summary} /></p>
			{:else if now && !task.attention}
				<p class="mt-0.5 line-clamp-3 leading-snug text-foreground/85" title={now.text}>
					<LinkedText text={now.text} />{#if now.at}<span class="text-muted-foreground">
							· {ago(now.at, live.now)}</span
						>{/if}
				</p>
				<DocMentions text={task.summaryRaw} shown={now.text} />
				{#if now.source === 'console'}
					<button
						type="button"
						class="mt-0.5 cursor-pointer text-xs text-sea hover:underline"
						onclick={() => onjump('now')}>see its console</button
					>
				{/if}
			{/if}
			{#if task.activity?.history === 'previous-session' && !task.attention}
				<p class="mt-1 text-xs text-muted-foreground">
					The worker was relaunched and has not reported since.
				</p>
			{/if}
			<RawDetails raw={task.summaryRaw} />
		</div>
	</div>

	{#if waits}
		<div
			class="mt-3 rounded-lg border px-3 py-2.5 {waits.owner === 'captain'
				? 'border-gold/50 bg-gold/5'
				: waits.owner === 'reviewers'
					? 'bg-muted/50'
					: 'border-warning/40 bg-warning/5'}"
			data-facts-waits={waits.owner}
		>
			<p
				class="font-semibold {waits.owner === 'captain'
					? 'text-gold'
					: waits.owner === 'reviewers'
						? 'text-foreground'
						: 'text-warning'}"
			>
				{waits.title}
			</p>
			<p class="mt-0.5 line-clamp-5 leading-snug whitespace-pre-line">
				<LinkedText text={waits.text} />
			</p>
			{#if ev && ev.decisions.length > 1}
				<ul class="mt-1.5 list-disc space-y-0.5 pl-5">
					{#each ev.decisions.slice(1) as d, i (i)}
						<li>{plainStatus('needs-decision', d.text)}</li>
					{/each}
				</ul>
			{/if}
			{#if waits.decision && waits.owner === 'captain'}
				<p class="mt-1.5 text-xs text-muted-foreground">
					Answer it in the chat: Firstmate passes your word to the crew.
				</p>
			{/if}
			{#if reviewing && prLink}
				<a
					href={prLink.href}
					target={prLink.external ? '_blank' : undefined}
					rel={prLink.external ? 'noreferrer' : undefined}
					class="mt-2 inline-flex h-7 items-center gap-1.5 rounded-md bg-gold px-2.5 font-semibold text-on-accent hover:bg-gold/90"
					><Compass class="size-3.5" aria-hidden="true" />Review</a
				>
			{/if}
		</div>
	{/if}

	<div class="[&>*:first-child]:mt-3"><TaskDecisions {task} /></div>

	<!-- At a glance. -->
	<dl
		class="mt-3 grid grid-cols-[5.75rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-y py-2.5"
		data-facts-glance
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
			{#if task.preview && previewChecks.stopped(task.id)}<span class="text-muted-foreground"
					>Stopped · reported {ago(task.preview.reportedAt, live.now)}</span
				>
			{:else if task.preview}<button
					type="button"
					class="inline-flex cursor-pointer items-center gap-1 text-sea hover:underline"
					onclick={(e) => onpreview(e.currentTarget as HTMLElement)}
					><MonitorPlay class="size-3.5" aria-hidden="true" />Open it</button
				><span class="text-muted-foreground"> · {ago(task.preview.reportedAt, live.now)}</span><a
					href={task.preview.url}
					target="_blank"
					rel="noreferrer"
					class="ml-1.5 inline-flex align-[-0.1em] text-muted-foreground hover:text-sea"
					title="Open {task.preview.url} in a new tab"
					aria-label="Open the preview in a new tab"
					data-facts-preview-link><ExternalLink class="size-3.5" aria-hidden="true" /></a
				>
			{:else}<span class="text-muted-foreground">None reported</span>{/if}
		</dd>
		{#if checks}
			{@const running = checks.outcome === 'running'}
			<dt class="text-muted-foreground">Checks</dt>
			<dd class="min-w-0">
				<button
					type="button"
					class="flex max-w-full cursor-pointer items-center gap-1.5 text-left hover:underline {checks.outcome ===
					'failed'
						? 'text-danger'
						: checks.outcome === 'passed'
							? 'text-success'
							: ''}"
					onclick={() => onjump('checks')}
					>{#if running}<LoaderCircle
							class="size-3.5 shrink-0 text-teal {task.busy ? 'motion-safe:animate-spin' : ''}"
							aria-hidden="true"
						/>{:else if checks.outcome === 'passed'}<Check
							class="size-3.5 shrink-0"
							aria-hidden="true"
						/>{/if}<span class="truncate">{checksLine(checks, live.now)}</span></button
				>
			</dd>
		{/if}
		{#if crewFold}
			<dt class="text-muted-foreground">Crew</dt>
			<dd class="min-w-0 truncate">
				{`${crewFold.stats.agents} agents${crewFold.stats.working ? `, ${crewFold.stats.working} working` : ''}${crewModel(crewFold.crew) ? ` · ${crewModel(crewFold.crew)}` : ''} · `}<button
					type="button"
					class="cursor-pointer text-sea hover:underline"
					onclick={() => onjump('crew')}>the lanes</button
				>
			</dd>
		{/if}
		{#if eta}
			<dt class="text-muted-foreground">Time</dt>
			<dd class="min-w-0 truncate {eta.tone === 'warning' ? 'text-warning' : ''}">{eta.text}</dd>
		{:else if detail?.time && detail.time.total > 0}
			<dt class="text-muted-foreground">Time</dt>
			<dd class="min-w-0 truncate">{duration(detail.time.total)} in all</dd>
		{/if}
		{#if record || reportFile}
			<dt class="text-muted-foreground">Report</dt>
			<dd class="min-w-0">
				{#if record}<DocChip doc={{ kind: 'record', record }} size="sm" />
				{:else if reportFile}<a
						href={docHref(reportFile)}
						class="font-mono text-xs break-all text-sea hover:underline">{reportFile}</a
					>{/if}
			</dd>
		{/if}
		<dt class="text-muted-foreground @max-2xl:hidden">Worker</dt>
		<dd class="flex min-w-0 flex-wrap items-center gap-x-1.5 @max-2xl:hidden">
			<span class="truncate"
				>{agentLine(task.worker) ?? 'Unknown'}{task.worker?.mode
					? ` · ${task.worker.mode}${task.worker.yolo ? `, yolo ${task.worker.yolo}` : ''}`
					: ''}</span
			><WhereBadge {task} />
		</dd>
		<dt class="text-muted-foreground @max-2xl:hidden">Last checked</dt>
		<dd
			class="min-w-0 truncate @max-2xl:hidden {task.current && !task.current.fresh
				? 'text-warning'
				: ''}"
		>
			{#if task.current?.observedAt}{ago(task.current.observedAt, live.now)}{task.current.fresh
					? ''
					: ' (cached)'}
			{:else}{ago(currentFleet()?.collectedAt, live.now)}{/if}
		</dd>
	</dl>

	{#if reviewing}
		{#snippet evidence()}
			<div class="mt-3"><ReviewPanel {task} {shots} /></div>
		{/snippet}
		{@render fold(
			'Review evidence',
			shotsText(detail ? shots.length : task.screenshots).toLowerCase(),
			Images,
			evidenceOpen,
			() => (evidenceOpen = !evidenceOpen),
			evidence
		)}
	{/if}

	{#snippet more()}
		{#if picture && picture !== 'console' && !reviewing}
			<div class="mt-4" bind:this={pictureBox}>
				<TaskPicture
					{task}
					{picture}
					href="/tasks/{encodeURIComponent(task.id)}?tab=screenshots"
					label="section-label"
					lines={10}
					onpreview={pictureBox ? () => onpreview(pictureBox!) : undefined}
				/>
			</div>
		{/if}
		<p class="mt-3 text-xs text-muted-foreground @2xl:hidden">
			{agentLine(task.worker) ?? 'Worker unknown'}{task.worker?.mode
				? ` · ${task.worker.mode}`
				: ''} · last checked {ago(
				task.current?.observedAt ?? currentFleet()?.collectedAt,
				live.now
			)}
		</p>
		<div class="mt-4 flex flex-wrap gap-2">
			{#if task.preview}
				<Button
					size="sm"
					variant="outline"
					onclick={(e: MouseEvent) => onpreview(e.currentTarget as HTMLElement)}
					><MonitorPlay />Live preview</Button
				>
			{/if}
			{#if prLink && !reviewing}
				<Button
					size="sm"
					variant="outline"
					href={prLink.href}
					target={prLink.external ? '_blank' : undefined}
					rel={prLink.external ? 'noreferrer' : undefined}
					><Compass />Review the pull request{#if prLink.external}<ExternalLink />{/if}</Button
				>
			{/if}
			<Button size="sm" variant="outline" href="/?chat={encodeURIComponent(task.id)}"
				><MessageSquare />Ask Firstmate</Button
			>
		</div>
		{#if time}
			<div class="mt-4 border-t pt-4" data-time>
				{@render time()}
			</div>
		{/if}
	{/snippet}
	{@render fold(
		'Worker, actions and time',
		detail?.time && detail.time.total > 0 ? duration(detail.time.total) : '',
		time ? Timer : ListTree,
		moreOpen,
		() => (moreOpen = !moreOpen),
		more
	)}
</div>
