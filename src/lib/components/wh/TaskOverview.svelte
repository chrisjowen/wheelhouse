<script lang="ts">
	import { page } from '$app/state';
	import { currentFleet, live } from '$lib/client/live.svelte';
	import { inbox } from '$lib/client/inbox.svelte';
	import { previewChecks } from '$lib/client/previewchecks.svelte';
	import { pullRequests } from '$lib/client/pullrequests';
	import { agentLine, nowLine, nowLabel, pictureFor, type ConsoleSample } from '$lib/card';
	import { documents } from '$lib/client/documents.svelte';
	import { docHref } from '$lib/docpath';
	import { ago } from '$lib/format';
	import { etaLine } from '$lib/insights';
	import { plainStatus } from '$lib/plain';
	import { awaitingReview, shotsText } from '$lib/review';
	import { prState } from '$lib/taskpage';
	import type { TaskDetail, TaskSummary } from '$lib/types';
	import { crewModel, hasCrew, type CrewReport } from '$lib/crewstructure';
	import { Button } from '$lib/components/ui/button';
	import {
		Compass,
		ExternalLink,
		Images,
		ListTree,
		MessageSquare,
		MonitorPlay,
		Timer,
		Users
	} from '@lucide/svelte';
	import DocChip from './docs/DocChip.svelte';
	import DocMentions from './DocMentions.svelte';
	import LinkedText from './LinkedText.svelte';
	import PhoneFold from './PhoneFold.svelte';
	import RawDetails from './RawDetails.svelte';
	import ReviewPanel from './ReviewPanel.svelte';
	import StageTrack from './StageTrack.svelte';
	import TaskDecisions from './inbox/TaskDecisions.svelte';
	import TaskPicture from './TaskPicture.svelte';
	import WhereBadge from './mates/WhereBadge.svelte';
	import { tone, textClass } from './tone';

	/**
	 * A task at a glance, as the task page's overview shows it: its project and crew, title and state, what it
	 * is doing now, anything waiting on the captain or Firstmate, the review
	 * evidence while it waits on the captain, a small passage and the time
	 * left, its actions, and its pull request, preview, last check and
	 * delivery, and its picture (card.ts pictureFor) unless that is the live
	 * console, which the Timeline beside it ends with. `detail` (the task's
	 * evidence) may still be on its way; until
	 * then what needs it is left out. `onpreview` opens the live preview from
	 * the button pressed; `ontime` makes the time left a button that shows the
	 * task's time. When the worker brought in helpers (`crew`), one line counts
	 * them, and `oncrew` shows their lanes in the Timeline.
	 */
	let {
		task,
		detail,
		onpreview,
		ontime,
		consoleSample = null,
		crew = null,
		oncrew
	}: {
		task: TaskSummary;
		detail: TaskDetail | null;
		onpreview?: (from: HTMLElement) => void;
		ontime?: () => void;
		consoleSample?: ConsoleSample | null;
		crew?: CrewReport | null;
		oncrew?: () => void;
	} = $props();
	const crewFold = $derived(hasCrew(crew?.fold) ? crew!.fold : null);

	const now = $derived(nowLine(task, consoleSample, live.now));
	const ev = $derived(detail?.evidence ?? null);
	const shots = $derived(ev?.screenshots.available ? ev.screenshots.value : []);
	const project = $derived(currentFleet()?.projects.find((p) => p.id === task.projectId));
	const t = $derived(tone(task));
	// The project's plugin review tab while one is on, else the PR on GitHub.
	const prLink = $derived(task.pr ? pullRequests.review(task.projectId, task.pr) : null);
	const e = $derived(task.eta && !task.eta.openEnded ? task.eta : null);
	const picture = $derived(pictureFor(task, !previewChecks.stopped(task.id)));
	let pictureBox = $state<HTMLElement>();
	// The report's permanent record in Documents, else the report file itself.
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
</script>

<p class="mt-5 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
	<span
		>{project?.name ?? task.projectId}{agentLine(task.worker)
			? ` · ${agentLine(task.worker)}`
			: ''}</span
	>
	<WhereBadge {task} />
</p>
<h1 class="mt-1 font-display text-[1.9rem] leading-tight font-medium text-balance">
	{task.title}
</h1>
<p
	class="mt-2 text-sm font-medium {t === 'normal' || t === 'landed'
		? 'text-muted-foreground'
		: textClass[t]}"
>
	{task.statusLabel}
</p>
{#if task.status === 'lost' && task.summary}
	<p class="mt-2 leading-relaxed"><LinkedText text={task.summary} /></p>
	<RawDetails raw={task.summaryRaw} />
{:else if now && !task.attention}
	<p class="mt-2 leading-relaxed" data-now={now.source}>
		<span class="mr-1 text-muted-foreground">{nowLabel(now)}</span><LinkedText
			text={now.text}
		/>{#if now.at}<span class="text-muted-foreground"
				>{` · ${now.source === 'pipeline' ? 'started ' : ''}${ago(now.at, live.now)}`}</span
			>{/if}
	</p>
	<DocMentions text={task.summaryRaw} shown={now.text} />
	<RawDetails raw={task.summaryRaw} />
{:else if task.summary && !task.attention}
	<p class="mt-2 leading-relaxed">
		{#if task.summaryIsHistory}<span class="mr-1 text-muted-foreground">Latest update:</span
			>{/if}<LinkedText text={task.summary} />
	</p>
	<DocMentions text={task.summaryRaw} shown={task.summary} />
	<RawDetails raw={task.summaryRaw} />
{/if}

{#if task.activity?.history === 'previous-session' && !task.attention}
	<p class="mt-2 text-muted-foreground">The worker was relaunched and has not reported since.</p>
	{#if now?.source === 'console'}
		<p class="mt-2 leading-relaxed">
			Last report from the previous session: <LinkedText
				text={task.activity.text}
			/>{#if task.activity.at}
				· {ago(task.activity.at, live.now)}{/if}
		</p>
	{/if}
{/if}

<!-- A decision shows as its decision box (TaskDecisions); without the inbox, as text. -->
{#if task.attention && !(task.attention.kind === 'decision' && inbox.hasDecision(task.id, page.data.inbox))}
	<div
		class="mt-5 rounded-xl p-4 {task.attention.owner === 'captain'
			? 'bg-sea/10'
			: task.attention.owner === 'reviewers'
				? 'bg-muted'
				: 'bg-warning/10'}"
	>
		<p
			class="text-sm font-medium {task.attention.owner === 'captain'
				? 'text-sea'
				: task.attention.owner === 'reviewers'
					? 'text-foreground'
					: 'text-warning'}"
		>
			{task.attention.owner === 'firstmate'
				? 'Waiting on Firstmate'
				: task.attention.owner === 'reviewers'
					? 'Waiting on reviewers'
					: task.attention.kind === 'review'
						? task.attention.approved
							? 'Ready for you to merge'
							: 'Ready for your review'
						: 'Your decision is needed'}
		</p>
		<p class="mt-1 text-sm leading-relaxed whitespace-pre-line">
			<LinkedText text={task.attention.text} />
		</p>
		{#if task.attention.owner === 'firstmate'}<DocMentions
				text={task.summaryRaw}
				shown={task.attention.text}
			/><RawDetails raw={task.summaryRaw} />{/if}
		{#if ev && ev.decisions.length > 1}
			<ul class="mt-2 list-disc space-y-1 pl-5 text-sm">
				{#each ev.decisions.slice(1) as d, i (i)}
					{@const plain = plainStatus('needs-decision', d.text)}
					<li>{plain}<RawDetails raw={d.text} {plain} /></li>
				{/each}
			</ul>
		{/if}
		{#if task.attention.kind === 'decision'}
			<p class="mt-2 text-xs text-muted-foreground">
				Answer through Firstmate: it passes your word to the crew.
			</p>
		{/if}
	</div>
{/if}

<TaskDecisions {task} />

{#if awaitingReview(task)}
	<!-- The review evidence comes first while the work waits on the captain (on a phone, folded
	     so the timeline is near; the bar at the foot of the page opens the review). -->
	<PhoneFold
		id="overview-review"
		title="Review evidence"
		hint={shotsText(detail ? shots.length : task.screenshots).toLowerCase()}
		icon={Images}
	>
		<div class="mt-5 max-md:mt-3"><ReviewPanel {task} {shots} /></div>
	</PhoneFold>
{/if}

{#if picture && picture !== 'console' && !awaitingReview(task)}
	<div class="mt-6" bind:this={pictureBox}>
		<TaskPicture
			{task}
			{picture}
			href="/tasks/{encodeURIComponent(task.id)}?tab=screenshots"
			label="text-xs font-medium tracking-[0.08em] text-muted-foreground uppercase"
			onpreview={onpreview && pictureBox ? () => onpreview(pictureBox!) : undefined}
		/>
	</div>
{/if}

<div class="mt-6">
	<StageTrack {task} />
</div>
{#if e}
	{@const l = etaLine(e)}
	{#if ontime}
		<button
			type="button"
			class="touch-target mt-4 flex items-center gap-2 text-left text-sm hover:underline {l.tone ===
			'warning'
				? 'text-warning'
				: 'text-muted-foreground'}"
			onclick={ontime}><Timer class="size-4 shrink-0" aria-hidden="true" />{l.text}</button
		>
	{:else}
		<p
			class="mt-4 flex items-center gap-2 text-sm {l.tone === 'warning'
				? 'text-warning'
				: 'text-muted-foreground'}"
		>
			<Timer class="size-4 shrink-0" aria-hidden="true" />{l.text}
		</p>
	{/if}
{/if}

{#if crewFold}
	{@const s = crewFold.stats}
	<p class="mt-2 flex items-center gap-2 text-sm text-muted-foreground" data-overview-crew>
		<Users class="size-4 shrink-0" aria-hidden="true" />
		<span
			>Crew: {s.agents} agents{s.working ? `, ${s.working} working` : ''}{crewModel(crewFold.crew)
				? ` · ${crewModel(crewFold.crew)}`
				: ''}{oncrew ? ' · ' : ''}{#if oncrew}<button
					type="button"
					class="touch-target text-sea hover:underline"
					onclick={oncrew}>see the lanes</button
				>{/if}</span
		>
	</p>
{/if}

<!-- On a phone the links and facts fold away under one row; the bar at the foot of the page
     carries the captain's call and the chat. -->
<PhoneFold
	id="overview-details"
	title="Links and details"
	hint={task.pr?.number ? `PR #${task.pr.number}` : ''}
	icon={ListTree}
>
	<div class="mt-6 flex flex-wrap gap-2 max-md:mt-3">
		{#if task.preview && onpreview}
			<Button
				variant={task.attention?.owner === 'captain' && !task.pr ? 'default' : 'outline'}
				onclick={(ev: MouseEvent) => onpreview(ev.currentTarget as HTMLElement)}
				data-open-preview><MonitorPlay />Live preview</Button
			>
		{/if}
		{#if task.passage.link && task.passage.link.url !== task.preview?.url && !awaitingReview(task)}
			<!-- The current step's declared link, e.g. the live site once Deployed. -->
			<Button variant="outline" href={task.passage.link.url} target="_blank" rel="noreferrer"
				>{task.passage.link.label}<ExternalLink /></Button
			>
		{/if}
		{#if prLink}
			<!-- A plugin's review tab while one is on for the project, else the PR on GitHub. -->
			<Button
				variant="outline"
				href={prLink.href}
				target={prLink.external ? '_blank' : undefined}
				rel={prLink.external ? 'noreferrer' : undefined}
				data-review-pr
				><Compass />Review the pull request{#if prLink.external}<ExternalLink />{/if}</Button
			>
		{/if}
		<!-- Opens the chat with this task already mentioned in the message box. -->
		<Button
			variant={task.attention?.owner === 'captain' && task.attention.kind === 'decision'
				? 'default'
				: 'outline'}
			href="/?chat={encodeURIComponent(task.id)}"><MessageSquare />Ask Firstmate about this</Button
		>
	</div>

	<dl class="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 border-t pt-5 text-sm max-md:mt-4 max-md:pt-4">
		<div>
			<dt class="text-muted-foreground">Pull request</dt>
			<dd>
				{#if task.pr}<a
						href={task.pr.url}
						target="_blank"
						rel="noreferrer"
						class="text-sea hover:underline">{task.pr.number ? `#${task.pr.number}` : 'Open'}</a
					>
					{#if ev?.pr.available}<span class="text-muted-foreground"
							>{prState(ev.pr.value.state, ev.pr.value.draft)}</span
						>{/if}
				{:else}<span class="text-muted-foreground">None yet</span>{/if}
			</dd>
		</div>
		<div>
			<dt class="text-muted-foreground">Preview</dt>
			<dd>
				{#if task.preview && previewChecks.stopped(task.id)}<span
						class="text-muted-foreground"
						data-preview-stopped>Stopped; reported {ago(task.preview.reportedAt, live.now)}</span
					>
				{:else if task.preview}<a
						href={task.preview.url}
						target="_blank"
						rel="noreferrer"
						class="inline-flex items-center gap-1 text-sea hover:underline"
						>Reported {ago(task.preview.reportedAt, live.now)}<ExternalLink
							class="size-3"
							aria-hidden="true"
						/></a
					>
				{:else}<span class="text-muted-foreground">None reported</span>{/if}
			</dd>
		</div>
		<div>
			<dt class="text-muted-foreground">Last checked</dt>
			<dd class={task.current && !task.current.fresh ? 'text-warning' : ''}>
				{#if task.current?.observedAt}{ago(task.current.observedAt, live.now)}{task.current.fresh
						? ''
						: ' (cached)'}
				{:else}{ago(currentFleet()?.collectedAt, live.now)}{/if}
			</dd>
		</div>
		{#if record || reportFile}
			<div class="col-span-2" data-overview-report>
				<dt class="text-muted-foreground">Report</dt>
				<dd class="mt-1">
					{#if record}<DocChip doc={{ kind: 'record', record }} size="sm" />
					{:else if reportFile}<a
							href={docHref(reportFile)}
							class="font-mono text-xs break-all text-sea hover:underline">{reportFile}</a
						>{/if}
				</dd>
			</div>
		{/if}
		{#if task.worker}
			<div>
				<dt class="text-muted-foreground">Delivery</dt>
				<dd>
					{task.worker.mode ?? 'Unknown'}{task.worker.yolo ? `, yolo ${task.worker.yolo}` : ''}
				</dd>
			</div>
		{/if}
	</dl>
</PhoneFold>
