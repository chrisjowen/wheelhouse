<script lang="ts">
	import { mateName } from '$lib/client/matenames.svelte';
	import { tick, type Snippet } from 'svelte';
	import {
		Bot,
		Check as CheckIcon,
		ChevronRight,
		CircleDashed,
		CornerDownRight,
		ExternalLink,
		FileText,
		GitMerge,
		GitPullRequest,
		Images,
		MessageSquare,
		MonitorPlay,
		Rocket,
		RotateCcw,
		ShieldCheck,
		Sparkles,
		User,
		Users,
		X
	} from '@lucide/svelte';
	import { live } from '$lib/client/live.svelte';
	import { previewChecks } from '$lib/client/previewchecks.svelte';
	import { ago, clock } from '$lib/format';
	import { pop } from '$lib/motion';
	import { underWay } from '$lib/tasklogbook';
	import { plainStatus } from '$lib/plain';
	import { stepGist } from '$lib/taskpage';
	import {
		strandOf,
		taskTimeline,
		type Shot,
		type Strand,
		type TimelineItem
	} from '$lib/tasktimeline';
	import { PARTY_LABEL, type TalkEntry } from '$lib/buildlog';
	import { crewAt, crewNote, hasCrew, type CrewReport } from '$lib/crewstructure';
	import type { PassageStep, TaskDetail, TaskSummary } from '$lib/types';
	import ChangeRequests from '../ChangeRequests.svelte';
	import LinkedText from '../LinkedText.svelte';
	import QuestionList from '../QuestionList.svelte';
	import { tone, textClass } from '../tone';
	import TaskBrief from './TaskBrief.svelte';
	import CrewLanes from './CrewLanes.svelte';

	/**
	 * The whole story of a task, oldest first, as compact rows: the
	 * instructions its worker was given (folded to their first line), then
	 * each stage it has reached with what happened in it, one row an entry: the
	 * worker's updates, questions, previews and screenshots, what Firstmate, the
	 * automated review and the captain said, and what happened to the work (the
	 * worker started, a validation run, a pull request ready or merged, a new
	 * run). A long entry shows its first line and opens in place. Each stage
	 * ends with what it produced (`evidence`, from the page), and the current
	 * one with the worker's live console (`now`); while the worker is at it,
	 * the current stage turns and says how long it has been working. Stages
	 * fold; the filter shows one strand of the story. When the worker brought in
	 * helpers (`crew`), the stage where the first joined holds the crew's lanes,
	 * and the filter gains a Crew strand; when it brought in none, or its crew
	 * cannot be read (`crewReason`), one line says so.
	 */
	let {
		task,
		detail,
		shots,
		strand = $bindable('all'),
		evidence,
		now,
		onshot,
		onpreview,
		crew = null,
		crewReason = null,
		widened = false,
		onwiden
	}: {
		task: TaskSummary;
		detail: TaskDetail;
		shots: Shot[];
		strand?: Strand | 'all';
		evidence: Snippet<[PassageStep]>;
		now?: Snippet;
		onshot: (url: string) => void;
		onpreview: () => void;
		/** How the worker's crew worked (lib/crewstructure.ts), once read. */
		crew?: CrewReport | null;
		/** Why the crew cannot be read, when it cannot. */
		crewReason?: string | null;
		/** The panel the Timeline is in is widened, and how to widen it (the home page's task panel). */
		widened?: boolean;
		onwiden?: () => void;
	} = $props();

	const talk = $derived(detail.build.conversation);
	const crewShown = $derived(hasCrew(crew?.fold) ? crew : null);
	const crewStart = $derived(crewShown ? crewAt(crewShown.fold) : null);
	const crewLine = $derived(crewNote(crew, crewReason));
	const tl = $derived(
		taskTimeline({
			steps: task.passage.steps,
			history: detail.timeline.available ? detail.timeline.value : [],
			talk: talk.available ? talk.value : null,
			shots,
			validations: detail.validations,
			runs: task.runs?.runs ?? [],
			preview: task.preview ? { url: task.preview.url, at: task.preview.reportedAt } : null,
			crewAt: crewStart === null ? null : new Date(crewStart).toISOString()
		})
	);
	const t = $derived(tone(task));
	/** Who gave the worker its instructions: Firstmate, or the second mate that owns the task. */
	const boss = $derived(
		task.secondMate ? `Second mate ${mateName(task.secondMate.id)}` : 'Firstmate'
	);
	const keep = (i: TimelineItem) => strand === 'all' || strandOf(i) === strand;
	const lastSection = $derived(tl.sections.findLast((s) => s.step.state !== 'skipped'));

	const FILTERS: { id: Strand | 'all'; label: string; title: string }[] = [
		{ id: 'all', label: 'All', title: 'Everything' },
		{ id: 'talk', label: 'Talk', title: 'The conversation' },
		{ id: 'updates', label: 'Updates', title: 'The worker’s updates' },
		{ id: 'checks', label: 'Checks', title: 'Checks and pull request' },
		{ id: 'crew', label: 'Crew', title: 'The worker and the helpers it brought in' }
	];
	const filters = $derived(FILTERS.filter((f) => f.id !== 'crew' || crewShown));
	// The Crew strand goes with the crew: a task without one shows everything.
	$effect(() => {
		if (strand === 'crew' && crew && !crewShown) strand = 'all';
	});
	let crewOpen = $state(true);

	// Every stage starts open, so the page reads as the whole story; one folds to a line. The
	// instructions start folded to their first line.
	let toggled = $state<Record<string, boolean>>({});
	const isOpen = (key: string) => toggled[`${task.id} ${key}`] ?? key !== 'brief';
	const flip = (key: string) => (toggled[`${task.id} ${key}`] = !isOpen(key));
	const keys = $derived(tl.sections.map((s) => s.step.key));
	const allOpen = $derived(keys.every(isOpen));
	function setAll(open: boolean) {
		for (const k of keys) toggled[`${task.id} ${k}`] = open;
	}

	let opened = $state<Record<string, boolean>>({});
	/** Longer than this, or more than a line, an entry shows its first line until opened. */
	const LONG = 110;
	const isLong = (text: string) => text.length > LONG || text.trim().includes('\n');
	const brief = $derived(detail.brief.available ? detail.brief.value : null);
	/** The instructions' first line, for their folded row. */
	const briefLine = $derived(
		(brief?.intent ?? brief?.spec ?? '')
			.split('\n')
			.map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
			.find(Boolean) ?? ''
	);
	/** The worker is at it: the current stage turns and its words shimmer. */
	const working = $derived(task.busy && task.status !== 'landed');
	function jump(id: string) {
		const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
		document
			.getElementById(id)
			?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
	}

	/**
	 * Bring the Checks section or the live console (Now) into view, unfolding
	 * the stage that holds it and showing everything when a filter hides it.
	 */
	export async function reveal(what: 'checks' | 'now' | 'crew') {
		const sec =
			what === 'checks'
				? tl.sections.find((x) => x.step.evidence.includes('validation'))
				: what === 'crew'
					? tl.sections.find((x) => x.items.some((i) => i.kind === 'crew'))
					: lastSection;
		if (sec) toggled[`${task.id} ${sec.step.key}`] = true;
		if (what === 'crew') {
			crewOpen = true;
			if (strand !== 'all' && strand !== 'crew') strand = 'all';
		} else if (what === 'checks' ? strand !== 'all' && strand !== 'checks' : strand !== 'all') {
			strand = 'all';
		}
		await tick();
		jump(what === 'checks' ? 'task-checks' : what === 'crew' ? 'task-crew' : 'now');
	}

	/** What a stage's current state is, in a few words. */
	function stateWords(s: PassageStep): string | null {
		if (s.state === 'skipped') return 'skipped';
		if (s.state !== 'current') return null;
		if (s.failed) return 'failed';
		if (task.status === 'landed') return null;
		return t === 'trouble'
			? `${task.statusLabel.toLowerCase()} here`
			: t === 'you'
				? 'waiting on you'
				: t === 'firstmate'
					? 'waiting on Firstmate'
					: task.status === 'done'
						? 'finished, with Firstmate'
						: 'in progress';
	}
	/** Who spoke in a conversation entry, and to whom. */
	const said = (e: TalkEntry): { who: string; what: string } => {
		switch (e.kind) {
			case 'question':
				return { who: 'The worker', what: `asked ${boss}` };
			case 'blocked':
				return { who: 'The worker', what: `asked ${boss} for help` };
			case 'review':
				return { who: 'The automated review', what: `asked ${boss}` };
			case 'steer':
				return { who: boss, what: 'to the worker' };
			case 'captain':
				return {
					who: 'You',
					what: e.to === 'worker' ? 'feedback, passed on to the worker' : `to ${boss}`
				};
		}
	};
	const OUTCOME: Record<TalkEntry['outcome']['state'], string> = {
		open: 'bg-warning/10 text-warning',
		answered: 'bg-success/10 text-success',
		cleared: 'bg-muted text-muted-foreground',
		read: 'bg-muted text-muted-foreground',
		unread: 'bg-sea/10 text-sea',
		sent: 'bg-muted text-muted-foreground'
	};
	const time = (at: string | null) => (at ? clock(at) : '');
</script>

<!-- One entry, one row: its icon, what happened (`main`), when, and what opens under it (`more`). -->
{#snippet row(Icon: typeof Bot, at: string | null, main: Snippet, more?: Snippet, iconClass = '')}
	<div class="flex items-start gap-2.5 text-sm leading-snug">
		<Icon
			class="mt-0.5 size-3.5 shrink-0 {iconClass || 'text-muted-foreground'}"
			aria-hidden="true"
		/>
		<div class="min-w-0 flex-1">
			{@render main()}
			{#if more}{@render more()}{/if}
		</div>
		<time class="tabular shrink-0 pt-px text-xs text-muted-foreground" datetime={at ?? undefined}
			>{time(at)}</time
		>
	</div>
{/snippet}

<!-- A long text shows its first line until opened (it stays in the page, so search finds it);
     `extra` (what else the entry holds) opens with it. -->
{#snippet clamp(id: string, text: string, extra?: Snippet)}
	{@const long = isLong(text) || !!extra}
	<div class="flex min-w-0 items-baseline gap-1.5">
		<p
			class="min-w-0 flex-1 {long && !opened[id]
				? 'line-clamp-1'
				: 'whitespace-pre-line'} text-foreground/85"
		>
			<LinkedText {text} />
		</p>
		{#if long}
			<button
				type="button"
				class="touch-target shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline"
				aria-expanded={!!opened[id]}
				onclick={() => (opened[id] = !opened[id])}>{opened[id] ? 'less' : 'more'}</button
			>
		{/if}
	</div>
	{#if extra}<div hidden={!opened[id]}>{@render extra()}</div>{/if}
{/snippet}

{#snippet who(name: string, what: string)}
	<span class="font-medium text-foreground">{name}</span>{#if what}<span
			class="ml-1 text-muted-foreground">{what}</span
		>{/if}
{/snippet}

{#snippet outcome(e: TalkEntry)}
	<span
		class="ml-1 rounded px-1.5 py-px text-[0.7rem] font-medium whitespace-nowrap {OUTCOME[
			e.outcome.state
		]}">{e.outcome.label}</span
	>
{/snippet}

{#snippet talkItem(e: TalkEntry)}
	{@const w = said(e)}
	{@const text = e.kind === 'captain' && e.body ? e.body : e.title}
	{@const body = e.kind !== 'captain' && !!e.body}
	{#snippet held()}
		{#if body}<p class="mt-0.5 whitespace-pre-line text-foreground/85">
				<LinkedText text={e.body ?? ''} />
			</p>{/if}
		{#if e.questions.length}<div class="mt-1.5"><QuestionList questions={e.questions} /></div>{/if}
	{/snippet}
	{#snippet head()}
		<p class="min-w-0">
			{@render who(w.who, w.what)}{@render outcome(e)}
		</p>
		<!-- What it said, its first line; an open question shows all of it, it waits on someone. -->
		{#if e.outcome.state === 'open'}
			{#if text}<p class="whitespace-pre-line text-foreground/85"><LinkedText {text} /></p>{/if}
			{@render held()}
		{:else if text}{@render clamp(
				`${e.id} text`,
				text,
				body || e.questions.length ? held : undefined
			)}{/if}
	{/snippet}
	{#snippet more()}
		{#if e.reply}
			{@const r = e.reply}
			<div class="mt-1 flex items-start gap-1.5" data-reply>
				<CornerDownRight
					class="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
					aria-hidden="true"
				/>
				<div class="min-w-0 flex-1">
					<p class="text-xs text-muted-foreground">
						{r.from === 'worker'
							? 'The worker noted'
							: `${r.from === 'captain' ? 'You' : PARTY_LABEL[r.from]} ${e.kind === 'steer' || e.kind === 'captain' ? 'replied' : 'answered'}`}
						· {time(r.at)}
					</p>
					{@render clamp(`${e.id} reply`, r.text)}
				</div>
			</div>
		{/if}
	{/snippet}
	{@render row(
		e.kind === 'review'
			? ShieldCheck
			: e.kind === 'captain'
				? User
				: e.kind === 'steer'
					? MessageSquare
					: Bot,
		e.at,
		head,
		more,
		e.outcome.state === 'open' ? 'text-warning' : ''
	)}
{/snippet}

{#snippet item(i: TimelineItem)}
	{#if i.kind === 'event' || i.kind === 'validation'}
		{#snippet main()}
			<p class="text-muted-foreground">
				{#if i.kind === 'validation'}
					<span class="text-foreground">Validation run started</span> · {i.run.text}
					{#if i.latest}
						· <button
							type="button"
							class="touch-target text-sea hover:underline"
							onclick={() => reveal('checks')}>See the checks</button
						>
					{/if}
				{:else}
					<span class={i.event === 'merged' ? 'font-medium text-success' : 'text-foreground'}
						>{i.event === 'launched' ? `${boss} started the worker` : i.text}</span
					>
					{#if i.url}
						<a
							href={i.url}
							target="_blank"
							rel="noreferrer"
							class="touch-target ml-1 inline-flex items-center gap-1 text-sea hover:underline"
							>Open<ExternalLink class="size-3" aria-hidden="true" /></a
						>
					{/if}
				{/if}
			</p>
		{/snippet}
		<div data-entry={i.kind}>
			{@render row(
				i.kind === 'validation'
					? ShieldCheck
					: i.event === 'launched'
						? Rocket
						: i.event === 'pr-ready'
							? GitPullRequest
							: i.event === 'merged'
								? GitMerge
								: CheckIcon,
				i.at,
				main,
				undefined,
				i.kind === 'event' && i.event === 'pr-ready'
					? 'text-sea'
					: i.kind === 'event' && i.event === 'merged'
						? 'text-success'
						: ''
			)}
		</div>
	{:else if i.kind === 'status'}
		{@const plain = plainStatus(i.state, i.text)}
		{@const raw = i.state ? `${i.state}: ${i.text.trim()}` : i.text}
		{#snippet rawLine()}
			<p class="mt-0.5 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
				<LinkedText text={raw} />
			</p>
		{/snippet}
		{#snippet main()}
			{@render clamp(
				`status ${i.at}`,
				plain,
				raw.trim() && raw.trim() !== plain.trim() ? rawLine : undefined
			)}
		{/snippet}
		<div data-entry="status">{@render row(Bot, i.at, main)}</div>
	{:else if i.kind === 'preview'}
		{@const current = task.preview?.url === i.url}
		{@const stopped = current && previewChecks.stopped(task.id)}
		{#snippet main()}
			<p class="min-w-0 truncate">
				{@render who('The worker', 'reported a live preview')}
				{#if !current}
					<span class="text-muted-foreground">· since replaced</span>
				{:else if stopped}
					<span class="text-muted-foreground" data-preview-stopped
						>· stopped. {previewChecks.checks[task.id]?.reason ?? ''}</span
					>
				{:else}
					· <button type="button" class="touch-target text-sea hover:underline" onclick={onpreview}
						>Open it</button
					>
				{/if}
			</p>
		{/snippet}
		<div data-entry="preview" title={i.url}>{@render row(MonitorPlay, i.at, main)}</div>
	{:else if i.kind === 'shots'}
		{#snippet main()}
			<p>
				{@render who(
					'The worker',
					`saved ${i.shots.length === 1 ? 'a screenshot' : `${i.shots.length} screenshots`}`
				)}
			</p>
			<div class="mt-1 flex flex-wrap gap-1.5">
				{#each i.shots as s (s.url)}
					<button
						type="button"
						class="w-20 shrink-0 cursor-zoom-in"
						onclick={() => onshot(s.url)}
						aria-label="Enlarge {s.name}"
						title={s.name}
					>
						<img
							src={s.url}
							alt={s.name}
							loading="lazy"
							class="aspect-[16/10] w-full rounded border object-cover object-top hover:border-foreground/40"
						/>
					</button>
				{/each}
			</div>
		{/snippet}
		<div data-entry="shots">{@render row(Images, i.at, main)}</div>
	{:else if i.kind === 'run'}
		{#snippet main()}
			<p>
				<span class="font-medium text-foreground">Run {i.run.n} started</span>
				{#if i.run.basis}<span class="text-muted-foreground">· {i.run.basis}</span>{/if}
			</p>
			{#if i.run.changes.length}<div class="mt-1"><ChangeRequests run={i.run} /></div>{/if}
		{/snippet}
		<div data-entry="run">{@render row(RotateCcw, i.at, main, undefined, 'text-sea')}</div>
	{:else if i.kind === 'talk'}
		<div data-entry="talk" data-talk={i.entry.kind}>{@render talkItem(i.entry)}</div>
	{:else if i.kind === 'crew' && crewShown}
		<div id="task-crew" class="scroll-mt-28">
			<CrewLanes
				report={crewShown}
				at={i.at}
				bind:open={crewOpen}
				focus={strand === 'crew'}
				{widened}
				{onwiden}
				onconsole={now ? () => reveal('now') : undefined}
			/>
		</div>
	{/if}
{/snippet}

<!-- Its stages beside it as its own width allows (TaskView makes it a container): it may be a panel. -->
<div class="grid @3xl:grid-cols-[minmax(0,1fr)_13rem]">
	<div class="min-w-0 px-4 pt-3 pb-6 sm:px-5">
		<div class="mb-3 flex items-center gap-2">
			<div
				class="inline-flex rounded-md border bg-card p-0.5 text-xs"
				role="group"
				aria-label="Show"
			>
				{#each filters as f (f.id)}
					<button
						type="button"
						class="rounded px-2.5 py-0.5 transition-colors max-md:min-h-9 {strand === f.id
							? 'bg-muted font-medium text-foreground'
							: 'text-muted-foreground hover:text-foreground'}"
						aria-pressed={strand === f.id}
						title={f.title}
						onclick={() => (strand = f.id)}>{f.label}</button
					>
				{/each}
			</div>
			<button
				type="button"
				class="touch-target ml-auto text-xs text-muted-foreground hover:text-foreground hover:underline"
				onclick={() => setAll(!allOpen)}>{allOpen ? 'Fold all' : 'Open all'}</button
			>
		</div>
		{#if !detail.timeline.available}
			<p class="mb-3 text-sm text-muted-foreground">
				Its history is not available: {detail.timeline.reason}
			</p>
		{/if}
		{#if crewLine}
			<p class="mb-3 flex items-center gap-1.5 text-xs text-muted-foreground" data-crew-note>
				<Users class="size-3.5 shrink-0" aria-hidden="true" />{crewLine}
			</p>
		{/if}

		<ol aria-label="Timeline">
			<!-- First, what the worker was told to do: its first line, opening to the whole brief. -->
			<li
				class="relative flex scroll-mt-28 gap-3 {isOpen('brief') ? 'pb-4' : 'pb-2.5'}"
				id="stage-brief"
				data-stage="brief"
			>
				<span class="absolute top-6 bottom-0 left-[9px] w-px bg-teal/50" aria-hidden="true"></span>
				<span
					class="relative z-10 grid size-5 shrink-0 place-items-center rounded-full border bg-card text-muted-foreground"
					><FileText class="size-3" aria-hidden="true" /></span
				>
				<div class="min-w-0 flex-1">
					<button
						type="button"
						class="touch-target group flex w-full min-w-0 items-baseline gap-2 text-left"
						aria-expanded={isOpen('brief')}
						onclick={() => flip('brief')}
					>
						<span class="shrink-0 text-sm font-semibold group-hover:underline">Instructions</span>
						<span class="min-w-0 flex-1 truncate text-sm text-muted-foreground"
							>{isOpen('brief') || !briefLine
								? `what ${boss} asked the worker to do`
								: briefLine}</span
						>
						<ChevronRight
							class="size-3.5 shrink-0 self-center text-muted-foreground transition-transform {isOpen(
								'brief'
							)
								? 'rotate-90'
								: ''}"
							aria-hidden="true"
						/>
					</button>
					<div class="mt-2" hidden={!isOpen('brief')}>
						<TaskBrief brief={detail.brief} taskId={task.id} />
					</div>
				</div>
			</li>

			{#each tl.sections as sec, n (sec.step.key)}
				{@const s = sec.step}
				{@const done = s.state === 'done'}
				{@const current = s.state === 'current'}
				{@const finished = current && task.status === 'landed' && !s.failed}
				{@const turning = current && working && !s.failed && !finished}
				{@const open = s.state !== 'skipped' && isOpen(s.key)}
				{@const items = sec.items.filter(keep)}
				{@const words = stateWords(s)}
				{@const gist = open ? null : stepGist(s, task, detail.evidence)}
				<li
					class="relative flex scroll-mt-28 gap-3 {open ? 'pb-4' : 'pb-2.5'}"
					id="stage-{s.key}"
					data-stage={s.key}
					data-state={s.state}
					data-open={open}
				>
					{#if n < tl.sections.length - 1 || tl.upcoming.length}
						<span
							class="absolute top-6 bottom-0 left-[9px] {done
								? 'w-px bg-teal/50'
								: 'w-0 border-l border-dotted border-input'}"
							aria-hidden="true"
						></span>
					{/if}
					<span
						class="relative z-10 grid size-5 shrink-0 place-items-center rounded-full text-[0.65rem] font-medium {done ||
						finished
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
						data-turning={turning || undefined}
					>
						{#if turning}<span
								class="absolute -inset-0.5 rounded-full border-2 border-transparent border-t-teal motion-safe:animate-spin"
								aria-hidden="true"
							></span>{/if}
						{#key s.state}
							{#if done || finished}<span class="grid place-items-center" in:pop
									><CheckIcon class="size-3" strokeWidth={3} aria-hidden="true" /></span
								>
							{:else if s.failed}<X class="size-3" aria-hidden="true" />
							{:else}{n + 1}{/if}
						{/key}
					</span>
					<div class="min-w-0 flex-1">
						<button
							type="button"
							class="touch-target group flex w-full min-w-0 items-baseline gap-2 text-left disabled:cursor-default"
							disabled={s.state === 'skipped'}
							aria-expanded={s.state === 'skipped' ? undefined : open}
							aria-controls="stage-body-{s.key}"
							onclick={() => flip(s.key)}
						>
							<span
								class="shrink-0 text-sm font-semibold group-enabled:group-hover:underline {s.state ===
								'skipped'
									? 'font-normal text-muted-foreground italic'
									: ''}">{s.label}</span
							>
							{#if turning}
								<span class="wh-shimmer shrink-0 text-xs text-teal" data-working
									>working{#if underWay(sec.at, live.now)}&nbsp;· {underWay(
											sec.at,
											live.now
										)}{/if}</span
								>
							{:else if words}
								<span
									class="shrink-0 text-xs {s.failed
										? 'text-danger'
										: t === 'normal' || t === 'landed' || s.state === 'skipped'
											? 'text-muted-foreground'
											: textClass[t]}">{words}</span
								>
							{/if}
							{#if s.state === 'skipped' && s.note}
								<span class="min-w-0 truncate text-xs text-muted-foreground" title={s.note}
									>· {s.note}</span
								>
							{:else if gist}
								<span class="min-w-0 truncate text-xs text-muted-foreground" title={gist}
									>· {gist}</span
								>
							{/if}
							{#if sec.at}<time
									class="tabular ml-auto shrink-0 text-xs text-muted-foreground"
									datetime={sec.at}
									title={ago(sec.at, live.now)}>{clock(sec.at)}</time
								>{/if}
							{#if s.state !== 'skipped'}<ChevronRight
									class="{sec.at
										? ''
										: 'ml-auto'} size-3.5 shrink-0 self-center text-muted-foreground transition-transform {open
										? 'rotate-90'
										: ''}"
									aria-hidden="true"
								/>{/if}
						</button>
						{#if open}
							<div id="stage-body-{s.key}" class="mt-1.5 space-y-1.5">
								{#if s.note}<p class="text-xs text-muted-foreground">
										<LinkedText text={s.note} />
									</p>{/if}
								{#each items as i, k (k)}
									{@render item(i)}
								{/each}
								{#if strand === 'all' || strand === 'checks'}<div class="space-y-2 pt-1">
										{@render evidence(s)}
									</div>{/if}
								{#if sec === lastSection && now}<div class="pt-1">{@render now()}</div>{/if}
							</div>
						{/if}
					</div>
				</li>
			{/each}

			{#if tl.upcoming.length}
				<li class="flex items-center gap-3 text-sm text-muted-foreground" data-stage="upcoming">
					<span
						class="grid size-5 shrink-0 place-items-center rounded-full border border-dashed bg-background"
						><CircleDashed class="size-3" aria-hidden="true" /></span
					>
					<p class="min-w-0 truncate text-xs">
						Still to come: {tl.upcoming.map((s) => s.label).join(' · ')}
					</p>
				</li>
			{/if}
		</ol>
	</div>

	<!-- On a wide screen, the spare width holds the story's outline: jump to any stage. -->
	<nav class="hidden border-l @3xl:block" aria-label="Stages">
		<div class="sticky top-[6.25rem] px-4 py-3 text-sm">
			<p class="text-xs font-medium tracking-wide text-muted-foreground uppercase">On this page</p>
			<ol class="mt-2 space-y-1.5">
				<li>
					<button type="button" class="hover:underline" onclick={() => jump('stage-brief')}
						>Instructions</button
					>
				</li>
				{#each tl.sections as sec (sec.step.key)}
					<li class="flex items-baseline gap-2">
						<button
							type="button"
							class="truncate hover:underline {sec.step.state === 'current'
								? 'font-medium'
								: sec.step.state === 'skipped'
									? 'text-muted-foreground italic'
									: ''}"
							onclick={() => jump(`stage-${sec.step.key}`)}>{sec.step.label}</button
						>
						{#if sec.at}<span class="tabular ml-auto shrink-0 text-xs text-muted-foreground"
								>{clock(sec.at)}</span
							>{/if}
					</li>
				{/each}
				{#each tl.upcoming as s (s.key)}
					<li class="text-muted-foreground italic">{s.label}</li>
				{/each}
				{#if now}
					<li>
						<button
							type="button"
							class="inline-flex items-center gap-1.5 font-medium hover:underline"
							onclick={() => reveal('now')}
							><Sparkles class="size-3.5 text-success" aria-hidden="true" />Now</button
						>
					</li>
				{/if}
			</ol>
		</div>
	</nav>
</div>
