<script lang="ts">
	/**
	 * The tab strip on the chat side of a focused task's panel, like an
	 * editor's activity bar: the Logbook first (its passage and timeline), then
	 * the task's views (Live preview, Changes, Crew, Docs, Screenshots,
	 * Timeline, Overview and each plugin's), each an icon over a short label,
	 * counted, and dotted while it holds something the captain has not opened.
	 * Picking a tab shows it in the panel (`onTab`); picking the open one folds
	 * the panel to this strip, and picking any while folded unfolds onto it.
	 * Widen and Fold sit at the bottom.
	 */
	import {
		BookOpen,
		FileText,
		GitPullRequest,
		Images,
		LayoutDashboard,
		ListTree,
		Maximize2,
		Minimize2,
		MonitorPlay,
		PanelRightClose,
		PanelRightOpen,
		Puzzle,
		Users
	} from '@lucide/svelte';
	import type { TaskTab } from '$lib/taskpage';

	let {
		tabs,
		active,
		fresh = [],
		folded = false,
		widened = false,
		onTab,
		onFold,
		onWiden
	}: {
		/** Every tab, the Logbook's first. */
		tabs: TaskTab[];
		active: string;
		/** Tabs with something new since the captain last opened them: dotted. */
		fresh?: string[];
		folded?: boolean;
		widened?: boolean;
		onTab: (tab: string) => void;
		onFold: (folded: boolean) => void;
		onWiden: (widened: boolean) => void;
	} = $props();

	const ICON: Record<string, typeof BookOpen> = {
		passage: BookOpen,
		overview: LayoutDashboard,
		timeline: ListTree,
		chat: Users,
		preview: MonitorPlay,
		changes: GitPullRequest,
		docs: FileText,
		screenshots: Images
	};
	const SHORT: Record<string, string> = {
		passage: 'Log',
		preview: 'Preview',
		screenshots: 'Shots'
	};
	const iconOf = (id: string) => ICON[id] ?? Puzzle;
	const shortOf = (t: TaskTab) => SHORT[t.id] ?? t.label;

	function onKey(e: KeyboardEvent, i: number) {
		const n = tabs.length;
		const to =
			e.key === 'ArrowDown'
				? (i + 1) % n
				: e.key === 'ArrowUp'
					? (i - 1 + n) % n
					: e.key === 'Home'
						? 0
						: e.key === 'End'
							? n - 1
							: -1;
		if (to < 0) return;
		e.preventDefault();
		onTab(tabs[to].id);
		document.getElementById(`panel-tab-${tabs[to].id}`)?.focus();
	}
</script>

<nav
	class="flex h-full w-16 shrink-0 flex-col items-center border-r bg-panel py-2"
	aria-label="The task's panel"
	data-panel-strip={folded ? 'folded' : 'open'}
>
	<div
		class="no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-y-auto"
		role="tablist"
		aria-orientation="vertical"
		aria-label="Task"
	>
		{#each tabs as t, i (t.id)}
			{@const Icon = iconOf(t.id)}
			{@const on = !folded && active === t.id}
			<button
				type="button"
				role="tab"
				id="panel-tab-{t.id}"
				aria-selected={on}
				aria-controls="panel-view"
				tabindex={active === t.id ? 0 : -1}
				class="relative flex w-14 shrink-0 cursor-pointer flex-col items-center gap-0.5 rounded-lg px-1 pt-2 pb-1.5 outline-none focus-visible:bg-muted {on
					? 'bg-muted text-foreground'
					: 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}"
				aria-label="{t.label}{t.count ? `, ${t.count}` : ''}{fresh.includes(t.id) && active !== t.id
					? ', something new'
					: ''}"
				title={folded ? `Show ${t.label}` : on ? `Fold the panel` : t.label}
				onclick={() => onTab(t.id)}
				onkeydown={(e) => onKey(e, i)}
				data-panel-tab={t.id}
			>
				{#if on}<span
						class="absolute top-2 bottom-2 -left-1 w-0.5 rounded-full bg-brass"
						aria-hidden="true"
					></span>{/if}
				<span class="relative">
					<Icon class="size-[1.15rem]" aria-hidden="true" />
					{#if t.count}<span
							class="absolute -top-1.5 -right-2.5 min-w-3.5 rounded-full bg-muted px-0.5 text-center text-[0.6rem] leading-3.5 text-muted-foreground tabular-nums"
							>{t.count}</span
						>{/if}
					{#if fresh.includes(t.id) && active !== t.id}<span
							class="absolute -bottom-0.5 -left-1 size-1.5 rounded-full bg-sea"
							aria-hidden="true"
							data-fresh
						></span>{/if}
				</span>
				<span class="w-full truncate text-center text-[0.65rem] leading-tight">{shortOf(t)}</span>
			</button>
		{/each}
	</div>
	<div class="mt-2 flex flex-col items-center gap-0.5 border-t pt-2">
		{#if !folded}
			<button
				type="button"
				class="flex w-14 cursor-pointer flex-col items-center gap-0.5 rounded-lg px-1 pt-2 pb-1.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
				title={widened
					? 'Give the chat its room back'
					: 'Widen the panel, for a big preview or diff'}
				aria-pressed={widened}
				onclick={() => onWiden(!widened)}
				data-panel-widen
				>{#if widened}<Minimize2 class="size-4" aria-hidden="true" />{:else}<Maximize2
						class="size-4"
						aria-hidden="true"
					/>{/if}<span class="text-[0.65rem] leading-tight">{widened ? 'Narrow' : 'Widen'}</span
				></button
			>
		{/if}
		<button
			type="button"
			class="flex w-14 cursor-pointer flex-col items-center gap-0.5 rounded-lg px-1 pt-2 pb-1.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
			title={folded ? 'Unfold the panel' : 'Fold the panel to this strip'}
			aria-expanded={!folded}
			onclick={() => onFold(!folded)}
			data-panel-fold
			>{#if folded}<PanelRightOpen class="size-4" aria-hidden="true" />{:else}<PanelRightClose
					class="size-4"
					aria-hidden="true"
				/>{/if}<span class="text-[0.65rem] leading-tight">{folded ? 'Unfold' : 'Fold'}</span
			></button
		>
	</div>
</nav>
