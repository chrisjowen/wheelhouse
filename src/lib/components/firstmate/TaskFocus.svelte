<script lang="ts" module>
	/** The Firstmate chat's switch: the conversation about the task, the one a focus opens on. */
	export const FIRSTMATE_TAB = 'firstmate';
</script>

<script lang="ts">
	/**
	 * The chat focused on one task, kept short over the conversation so the
	 * chat keeps the height. One line: the task's state as its live icon, its
	 * project, its title, its flag (what it is doing or asks on hover), its
	 * passage on a wide screen (picking it opens the Timeline) and the way back
	 * to the whole conversation. Under it, the task page's switches: the
	 * Firstmate chat about it first (where a call waiting on the captain is
	 * answered, marked while one waits), then the task's own (Overview,
	 * Timeline, Crew, Live preview, Changes, Docs, Screenshots and each
	 * plugin's), as TaskView reports them.
	 */
	import { ArrowLeft, Check } from '@lucide/svelte';
	import type { LineState } from '$lib/ondeck';
	import type { ProjectLabel } from '$lib/projectnames';
	import { segments, type RailFlag } from '$lib/taskrail';
	import type { TaskTab } from '$lib/taskpage';
	import type { TaskSummary } from '$lib/types';
	import StateIcon from './StateIcon.svelte';

	let {
		id,
		task,
		project,
		flag,
		state = null,
		line,
		tabs,
		active,
		callWaiting = false,
		onTab,
		onBack
	}: {
		id: string;
		task: TaskSummary | null;
		project: ProjectLabel | null;
		flag: RailFlag | null;
		/** Its state, as its icon on the rail draws it. */
		state?: LineState | null;
		/** What it is doing, or what it asks. */
		line: string | null;
		/** The task's own switches, from TaskView. */
		tabs: TaskTab[];
		active: string;
		/** A call about it waits on the captain: the chat's switch is marked. */
		callWaiting?: boolean;
		onTab: (tab: string) => void;
		onBack: () => void;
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

<section class="border-b bg-panel" aria-label="Focused task" data-task-focus={id}>
	<div class="flex min-w-0 items-center gap-2.5 px-4 pt-2.5 sm:px-6 lg:px-10">
		{#if state}<StateIcon {state} class="size-5 shrink-0" />{/if}
		{#if project}<span
				class="hidden shrink-0 items-center gap-1.5 font-mono text-xs text-muted-foreground sm:inline-flex"
				title={project.full}
				><span class="thread-dot" data-hue={project.hue} aria-hidden="true"
				></span>{project.label}</span
			>{/if}
		<h2
			class="min-w-0 shrink truncate font-title text-[1.4rem] leading-tight font-normal"
			title={task?.title ?? id}
		>
			{task?.shortTitle ?? id}
		</h2>
		{#if flag}<span
				class="shrink-0 text-sm font-semibold {TONE[flag.tone]}"
				title={line ?? undefined}
				data-focus-state>{flag.label}</span
			>{/if}
		<span class="min-w-0 flex-1"></span>
		{#if steps.length}
			<!-- The passage, in a line: picking it opens the Timeline. -->
			<button
				type="button"
				class="hidden min-w-0 shrink-[6] cursor-pointer items-center gap-1 overflow-hidden rounded-md px-1.5 py-1 text-xs whitespace-nowrap hover:bg-muted xl:flex"
				title="Open the Timeline"
				onclick={() => onTab('timeline')}
				data-focus-passage
			>
				{#each steps as s, i (s.key)}
					{#if i}<span
							class="h-px w-3 {s.state === 'next' ? 'bg-border' : 'bg-teal/60'}"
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
							/>{/if}{s.short}</span
					>
				{/each}
			</button>
		{/if}
		<button
			type="button"
			class="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium hover:bg-muted max-md:ml-auto max-md:h-11"
			title="Back to the whole conversation (Esc, ⌥0)"
			onclick={onBack}
			data-focus-back
			><ArrowLeft class="size-4" aria-hidden="true" /><span class="max-sm:sr-only"
				>All conversation</span
			><span
				class="ml-1 rounded border px-1 font-mono text-[0.6rem] text-muted-foreground max-md:hidden"
				aria-hidden="true">Esc</span
			></button
		>
	</div>

	<div class="flex min-w-0 items-center">
		<div
			class="no-scrollbar flex h-10 min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-2 sm:px-4 lg:px-8"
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
					class="-mb-px inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-2.5 text-[0.95rem] font-semibold tracking-[0.1em] whitespace-nowrap transition-colors [font-variant-caps:all-small-caps] {active ===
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
						></span>{/if}{#if tab.count}<span
							class="rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums"
							>{tab.count}</span
						>{/if}
				</button>
			{/each}
		</div>
	</div>
</section>
