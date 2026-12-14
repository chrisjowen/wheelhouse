<script lang="ts">
	/**
	 * The logbook column beside a focused task's chat: always in view, so how
	 * the work is going never hides behind a tab. Across its top, the task's
	 * views (Overview, Timeline, Crew, Live preview, Changes, Docs,
	 * Screenshots and each plugin's), each opening as a sheet over the chat
	 * (`onTab`); under them, what waits on someone, then its passage, each
	 * stage with the latest of what happened in it (lib/tasklogbook.ts), an
	 * entry opening the view that shows it best. `folded`, it is a spine of
	 * the same views' icons (`onFold` folds and unfolds it). `tabbed` (a narrow
	 * screen, where it is a tab beside the views) it draws its passage alone.
	 */
	import {
		Check,
		Compass,
		FileText,
		GitPullRequest,
		Images,
		LayoutDashboard,
		ListTree,
		MonitorPlay,
		PanelRightClose,
		PanelRightOpen,
		Puzzle,
		Users
	} from '@lucide/svelte';
	import { pullRequests } from '$lib/client/pullrequests';
	import { clock } from '$lib/format';
	import { awaitingReview } from '$lib/review';
	import { stageLines } from '$lib/tasklogbook';
	import type { TaskTab } from '$lib/taskpage';
	import { taskTimeline } from '$lib/tasktimeline';
	import type { PassageStep, TaskDetail, TaskSummary } from '$lib/types';
	import LinkedText from '$lib/components/wh/LinkedText.svelte';

	let {
		task,
		detail,
		tabs,
		active = null,
		fresh = [],
		folded = false,
		tabbed = false,
		onTab,
		onFold
	}: {
		task: TaskSummary;
		/** The task's evidence, once read: its history, conversation and checks. */
		detail: TaskDetail | null;
		/** The task's views, as the focus has them. */
		tabs: TaskTab[];
		/** The view open as a sheet, if any. */
		active?: string | null;
		/** Views with something new since the captain last opened them: marked. */
		fresh?: string[];
		folded?: boolean;
		/** A tab among the task's views: no heading, views or fold of its own. */
		tabbed?: boolean;
		onTab: (tab: string) => void;
		onFold: (folded: boolean) => void;
	} = $props();

	const ICON: Record<string, typeof Check> = {
		overview: LayoutDashboard,
		timeline: ListTree,
		crew: Users,
		chat: Users,
		preview: MonitorPlay,
		changes: GitPullRequest,
		docs: FileText,
		screenshots: Images
	};
	const iconOf = (id: string) => ICON[id] ?? Puzzle;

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

	const prLink = $derived(task.pr ? pullRequests.review(task.projectId, task.pr) : null);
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
	<span
		class="relative z-10 mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full border-2 {step.failed
			? 'border-danger bg-card'
			: DOT[step.state]}"
		aria-hidden="true"
		>{#if step.state === 'done'}<Check
				class="size-3"
				strokeWidth={3}
			/>{:else if step.state === 'current'}<span
				class="size-1.5 rounded-full {step.failed ? 'bg-danger' : 'bg-gold'}"
			></span>{/if}</span
	>
	<span class="flex min-w-0 flex-1 items-baseline gap-2">
		<span
			class="min-w-0 flex-1 truncate {step.state === 'current'
				? 'font-semibold text-foreground'
				: step.state === 'done'
					? 'font-medium text-foreground/90'
					: 'text-muted-foreground'} {step.state === 'upcoming' ? 'italic' : ''}"
			>{step.label}{#if step.state === 'skipped'}<span class="font-normal">
					· skipped</span
				>{/if}</span
		>
		{#if at}<span class="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
				>{clock(at)}</span
			>{/if}
	</span>
	{#if !last}<span
			class="absolute top-6 bottom-0 left-[0.5625rem] w-px bg-border"
			aria-hidden="true"
		></span>{/if}
{/snippet}

{#if folded}
	<nav
		class="flex h-full w-12 flex-col items-center gap-1 border-l bg-panel py-2"
		aria-label="The task's views"
		data-logbook="folded"
	>
		<button
			type="button"
			class="mb-1 grid size-9 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
			aria-label="Show the passage and timeline"
			title="Show the passage and timeline"
			onclick={() => onFold(false)}
			data-logbook-unfold><PanelRightOpen class="size-4" /></button
		>
		<span
			class="mb-1 text-[0.65rem] font-semibold text-muted-foreground tabular-nums"
			title="Passage: step {reached} of {total}">{reached}/{total}</span
		>
		{#each tabs as t (t.id)}
			{@const Icon = iconOf(t.id)}
			<button
				type="button"
				class="relative grid size-9 cursor-pointer place-items-center rounded-lg hover:bg-muted {active ===
				t.id
					? 'bg-muted text-foreground'
					: 'text-muted-foreground hover:text-foreground'}"
				aria-label={t.label}
				aria-pressed={active === t.id}
				title={t.label}
				onclick={() => onTab(t.id)}
				data-logbook-view={t.id}
				><Icon class="size-4" />{#if fresh.includes(t.id) && active !== t.id}<span
						class="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-sea"
						aria-label="something new"
					></span>{/if}</button
			>
		{/each}
	</nav>
{:else}
	<aside
		class="flex h-full min-h-0 flex-col bg-panel"
		aria-label="Passage and timeline"
		data-logbook
	>
		{#if !tabbed}
			<div class="flex h-11 shrink-0 items-center gap-2 border-b pr-2 pl-5">
				<h2 class="mono-label flex-1 truncate">Passage &amp; timeline</h2>
				<button
					type="button"
					class="grid size-8 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
					aria-label="Fold the passage and timeline"
					title="Fold the passage and timeline to a strip"
					onclick={() => onFold(true)}
					data-logbook-fold><PanelRightClose class="size-4" /></button
				>
			</div>
			<div
				class="flex shrink-0 flex-wrap gap-1.5 border-b px-4 py-3"
				role="toolbar"
				aria-label="The task's views"
			>
				{#each tabs as t (t.id)}
					{@const Icon = iconOf(t.id)}
					<button
						type="button"
						class="relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[0.82rem] transition-colors {active ===
						t.id
							? 'border-gold/70 bg-gold/10 text-foreground'
							: 'bg-card text-foreground/85 hover:bg-muted'}"
						aria-pressed={active === t.id}
						onclick={() => onTab(t.id)}
						data-logbook-view={t.id}
						><Icon
							class="size-3.5 text-muted-foreground"
							aria-hidden="true"
						/>{t.label}{#if t.count}<span class="text-xs text-muted-foreground tabular-nums"
								>{t.count}</span
							>{/if}{#if fresh.includes(t.id) && active !== t.id}<span
								class="size-1.5 rounded-full bg-sea"
								role="img"
								aria-label="something new"
								data-fresh
							></span>{/if}</button
					>
				{/each}
			</div>
		{/if}

		<div
			class="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8 {tabbed ? 'sm:px-6' : ''}"
		>
			{#if waits}
				<div
					class="mb-5 rounded-lg border p-3.5 {waits.owner === 'captain'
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
					<p class="mt-1 line-clamp-4 text-sm leading-relaxed whitespace-pre-line">
						<LinkedText text={waits.text} />
					</p>
					{#if waits.decision && waits.owner === 'captain'}
						<p class="mt-2 text-xs text-muted-foreground">
							Answer it in the chat: Firstmate passes your word to the crew.
						</p>
					{/if}
					{#if (awaitingReview(task) && prLink) || task.preview}
						<div class="mt-3 flex flex-wrap gap-2">
							{#if awaitingReview(task) && prLink}
								<a
									href={prLink.href}
									target={prLink.external ? '_blank' : undefined}
									rel={prLink.external ? 'noreferrer' : undefined}
									class="inline-flex h-8 items-center gap-1.5 rounded-md bg-gold px-3 text-sm font-semibold text-on-accent hover:bg-gold/90"
									data-logbook-review><Compass class="size-3.5" aria-hidden="true" />Review</a
								>
							{/if}
							{#if task.preview}
								<button
									type="button"
									class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border bg-card px-3 text-sm hover:bg-muted"
									onclick={() => onTab('preview')}
									><MonitorPlay class="size-3.5" aria-hidden="true" />Live preview</button
								>
							{/if}
						</div>
					{/if}
				</div>
			{/if}

			<h3 class="section-label mb-3">Passage · {reached} of {total}</h3>
			<ol class="text-sm" data-logbook-passage>
				{#each tl.sections as s, n (s.step.key)}
					{@const { lines, earlier } = stageLines(s.items)}
					{@const last = n === tl.sections.length - 1 && !tl.upcoming.length}
					<li class="relative pb-4" data-logbook-step={s.step.key} data-state={s.step.state}>
						<div class="flex items-start gap-3">{@render stepRow(s.step, s.at, last)}</div>
						{#if earlier || lines.length}
							<ul class="mt-1.5 ml-7.5 space-y-1">
								{#if earlier}
									<li>
										<button
											type="button"
											class="cursor-pointer text-xs text-muted-foreground hover:text-foreground hover:underline"
											onclick={() => onTab('timeline')}
											>{earlier} earlier · the whole timeline</button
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
												><span class="line-clamp-3">{l.text}</span></button
											>
										{:else}
											<span class="line-clamp-3 min-w-0 flex-1 text-foreground/85">{l.text}</span>
										{/if}
									</li>
								{/each}
							</ul>
						{:else if s.step.state === 'current' && !detail}
							<p class="mt-1.5 ml-7.5 text-xs text-muted-foreground" role="status">
								Reading its log…
							</p>
						{/if}
					</li>
				{/each}
				{#each tl.upcoming as step, n (step.key)}
					<li class="relative pb-4" data-logbook-step={step.key} data-state="upcoming">
						<div class="flex items-start gap-3">
							{@render stepRow(step, null, n === tl.upcoming.length - 1)}
						</div>
					</li>
				{/each}
			</ol>
		</div>
	</aside>
{/if}
