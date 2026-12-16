<script lang="ts" module>
	/** The Firstmate chat's switch: the conversation about the task, the one a focus opens on. */
	export const FIRSTMATE_TAB = 'firstmate';
</script>

<script lang="ts">
	/**
	 * The chat focused on one task, kept short over the conversation so the
	 * chat keeps the height. One line: the task's state as its live icon, its
	 * project, its title (whole on hover), its passage as the rail's small
	 * track with the step it is on (opened to every step on asking; picking
	 * them opens the Timeline), one status (its flag when something waits or
	 * is wrong, else the step) and the way back to the whole conversation. Under it, the task page's switches: the
	 * Firstmate chat about it first (where a call waiting on the captain is
	 * answered, marked while one waits), then the task's own (Overview,
	 * Timeline, Crew, Live preview, Changes, Docs, Screenshots and each
	 * plugin's), as TaskView reports them. `split` (a wide screen, where the
	 * logbook column beside the chat holds the task's views) draws the line alone.
	 */
	import { ArrowLeft, Check, Megaphone } from '@lucide/svelte';
	import type { LineState } from '$lib/ondeck';
	import type { ProjectLabel } from '$lib/projectnames';
	import { segments, type RailFlag } from '$lib/taskrail';
	import type { TaskTab } from '$lib/taskpage';
	import type { TaskSummary } from '$lib/types';
	import StateIcon from './StateIcon.svelte';
	import CloseButton from '$lib/components/wh/CloseButton.svelte';

	let {
		id,
		task,
		project,
		flag,
		sign = null,
		line,
		tabs,
		active,
		callWaiting = false,
		fresh = [],
		split = false,
		onTab,
		onBack,
		onTellFleet
	}: {
		id: string;
		task: TaskSummary | null;
		project: ProjectLabel | null;
		flag: RailFlag | null;
		/** Its state, as its icon on the rail draws it. */
		sign?: LineState | null;
		/** What it is doing, or what it asks. */
		line: string | null;
		/** The task's own switches, from TaskView. */
		tabs: TaskTab[];
		active: string;
		/** A call about it waits on the captain: the chat's switch is marked. */
		callWaiting?: boolean;
		/** Switches with something new since the captain last opened them (a preview, a pull request): marked. */
		fresh?: string[];
		/** The task's views are beside the chat, not switches under this line. */
		split?: boolean;
		onTab: (tab: string) => void;
		onBack: () => void;
		/** Tell the fleet about it (while Fleet's notifications are on): starts a message with @fleet. */
		onTellFleet?: () => void;
	} = $props();

	const TONE: Record<RailFlag['tone'], string> = {
		danger: 'text-danger',
		call: 'text-gold',
		warning: 'text-warning',
		busy: 'text-working',
		muted: 'text-muted-foreground',
		success: 'text-teal',
		quiet: 'text-muted-foreground'
	};
	const switches = $derived([{ id: FIRSTMATE_TAB, label: 'Chat' } as TaskTab, ...tabs]);
	const steps = $derived(task ? segments(task) : []);
	/** The step it is on, and where in the passage; the rest of the passage only on asking. */
	const now = $derived.by(() => {
		const at = steps.findIndex((s) => s.state === 'now');
		const i = at < 0 ? steps.length - 1 : at;
		return steps[i] ? { label: steps[i].label, at: i } : null;
	});
	let passageOpen = $state(false);
	/** Only what is wrong or waits on someone says its flag in words; otherwise the step it is on. */
	const spoken = (t: RailFlag['tone']) => t === 'danger' || t === 'call' || t === 'warning';
	const tone = $derived<RailFlag['tone']>(flag?.tone ?? 'quiet');
	const status = $derived(
		flag && spoken(flag.tone) ? flag.label : (now?.label ?? flag?.label ?? null)
	);
	// The step now on the track, in the status's colour; a working one shimmers.
	const NOW: Record<RailFlag['tone'], string> = {
		danger: 'bg-danger',
		call: 'bg-gold',
		warning: 'bg-warning',
		busy: 'bg-working seg-live',
		muted: 'bg-muted-foreground/60',
		success: 'bg-teal',
		quiet: 'bg-muted-foreground/40'
	};

	function onKey(e: KeyboardEvent, i: number) {
		const n = switches.length;
		const to =
			e.key === 'ArrowRight'
				? (i + 1) % n
				: e.key === 'ArrowLeft'
					? (i - 1 + n) % n
					: e.key === 'Home'
						? 0
						: e.key === 'End'
							? n - 1
							: -1;
		if (to < 0) return;
		e.preventDefault();
		onTab(switches[to].id);
		document.getElementById(`tab-${switches[to].id}`)?.focus();
	}
</script>

<section class="@container border-b bg-panel" aria-label="Focused task" data-task-focus={id}>
	<!-- Only the title gives way as the row narrows: everything else keeps its width, so nothing overlaps. -->
	<div class="flex min-w-0 items-center gap-3 px-4 pt-2.5 sm:px-6 lg:px-10 {split ? 'pb-2.5' : ''}">
		{#if sign}<StateIcon state={sign} class="size-5 shrink-0" />{/if}
		{#if project}<span
				class="hidden shrink-0 items-center gap-1.5 font-mono text-xs text-muted-foreground @xl:inline-flex"
				title={project.full}
				><span class="thread-dot" data-hue={project.hue} aria-hidden="true"
				></span>{project.label}</span
			>{/if}
		<h2
			class="min-w-0 flex-1 truncate font-title text-[1.4rem] leading-tight font-normal"
			title={task?.title ?? id}
		>
			{task?.shortTitle ?? id}
		</h2>
		{#if status}
			<!-- One status, as the rail says it: the flag when something waits or is wrong, else the step it is on. -->
			<span
				class="flex shrink-0 items-center gap-1.5 text-sm whitespace-nowrap"
				title={line ?? flag?.label ?? undefined}
				data-focus-state
			>
				<span class="font-semibold {TONE[tone]}">{status}</span>
				{#if steps.length && now}
					<button
						type="button"
						class="hidden shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground @md:flex"
						aria-expanded={passageOpen}
						aria-label="Passage: step {now.at + 1} of {steps.length}, {now.label}. {passageOpen
							? 'Show only the step it is on'
							: 'Show every step'}"
						title={passageOpen ? 'Show only the step it is on' : 'Show every step of its passage'}
						onclick={() => (passageOpen = !passageOpen)}
						data-focus-passage
					>
						<span class="hidden w-14 gap-[2px] @lg:flex" aria-hidden="true">
							{#each steps as s (s.key)}
								<span
									class="h-[3px] min-w-0 flex-1 rounded-full {s.state === 'done'
										? 'bg-teal/70'
										: s.state === 'now'
											? NOW[tone]
											: 'bg-border'}"
								></span>
							{/each}
						</span>
						<span class="tabular-nums" aria-hidden="true">{now.at + 1}/{steps.length}</span>
					</button>
				{/if}
			</span>
		{/if}
		{#if onTellFleet}
			<button
				type="button"
				class="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground max-md:h-11"
				title="Tell the fleet about this task: starts a message to @fleet, and you pick a review request, a question, a blocker or a note"
				onclick={onTellFleet}
				data-tell-fleet-open
				><Megaphone class="size-4" aria-hidden="true" /><span class="sr-only @4xl:not-sr-only"
					>Tell the fleet</span
				></button
			>
		{/if}
		<button
			type="button"
			class="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground max-md:h-11"
			title="Back to the whole conversation (Esc, ⌥0)"
			onclick={onBack}
			data-focus-back
			><ArrowLeft class="size-4" aria-hidden="true" /><span class="sr-only @4xl:not-sr-only"
				>All conversation</span
			><kbd
				class="ml-0.5 hidden rounded border px-1 font-mono text-[0.6rem] text-muted-foreground @4xl:inline"
				aria-hidden="true">Esc</kbd
			></button
		>
	</div>

	{#if !split}
		<div class="flex min-w-0 items-center">
			<div
				class="no-scrollbar flex h-10 min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-1.5 sm:px-3.5 lg:px-7.5"
				role="tablist"
				aria-label="Task"
			>
				{#each switches as tab, i (tab.id)}
					<button
						type="button"
						role="tab"
						id="tab-{tab.id}"
						aria-selected={active === tab.id}
						aria-controls={tab.id === FIRSTMATE_TAB ? undefined : `panel-${tab.id}`}
						tabindex={active === tab.id ? 0 : -1}
						class="-mb-px inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-2.5 text-[0.95rem] font-semibold tracking-[0.1em] whitespace-nowrap transition-colors outline-none [font-variant-caps:all-small-caps] focus-visible:bg-muted/70 focus-visible:text-foreground {active ===
						tab.id
							? 'border-brass text-foreground'
							: 'border-transparent text-muted-foreground hover:text-foreground'}"
						onclick={() => onTab(tab.id)}
						onkeydown={(e) => onKey(e, i)}
						data-switch={tab.id}
					>
						{tab.label}{#if tab.id === FIRSTMATE_TAB && callWaiting}<span
								class="size-1.5 rounded-full bg-gold"
								role="img"
								aria-label="a call waits on you"
							></span>{/if}{#if fresh.includes(tab.id) && active !== tab.id}<span
								class="size-1.5 rounded-full bg-sea"
								role="img"
								aria-label="something new"
								data-fresh
							></span>{/if}{#if tab.count}<span
								class="rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums"
								>{tab.count}</span
							>{/if}
					</button>
				{/each}
			</div>
			<!-- A task's view over the chat closes back to the chat (Esc does too). -->
			{#if active !== FIRSTMATE_TAB}
				<CloseButton
					label="Close {switches.find((t) => t.id === active)?.label ??
						'this view'}, back to the chat"
					title="Close, back to the chat (Esc)"
					class="mr-2 sm:mr-4 lg:mr-8"
					onclose={() => onTab(FIRSTMATE_TAB)}
					data-switch-close
				/>
			{/if}
		</div>
	{/if}
	<!-- Every step, on asking: picking it opens the Timeline. -->
	{#if passageOpen}
		<button
			type="button"
			class="mx-2 mb-1.5 no-scrollbar flex max-w-full min-w-0 cursor-pointer items-center gap-1 overflow-x-auto rounded-md px-1.5 py-1 text-xs whitespace-nowrap hover:bg-muted sm:mx-4 lg:mx-8"
			title="Open the Timeline"
			onclick={() => onTab('timeline')}
		>
			{#each steps as s, i (s.key)}
				{#if i}<span
						class="h-px w-3 shrink-0 {s.state === 'next' ? 'bg-border' : 'bg-teal/60'}"
						aria-hidden="true"
					></span>{/if}
				<span
					class="inline-flex items-center gap-0.5 {s.state === 'now'
						? `font-semibold ${flag ? TONE[flag.tone] : 'text-foreground'}`
						: s.state === 'done'
							? 'text-muted-foreground'
							: 'text-muted-foreground/70 italic'}"
					>{#if s.state === 'done'}<Check
							class="size-3 text-teal"
							aria-hidden="true"
						/>{/if}{s.label}</span
				>
			{/each}
		</button>
	{/if}
</section>
