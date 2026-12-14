<script lang="ts">
	/**
	 * The tabs across the top of a focused task's panel: the Overview first
	 * (what the task is, where it is in its passage, what is next), then the
	 * Timeline and the task's views (Live preview, Changes, Crew, Docs,
	 * Screenshots and each plugin's), each counted and dotted while it holds
	 * something the captain has not opened. Picking a tab shows it in the panel
	 * (`onTab`); Widen and Fold sit at the row's end. Folded, the panel is a
	 * narrow spine of the same tabs as icons, and picking one unfolds onto it.
	 */
	import {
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
		/** Every tab, the Overview's first. */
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

	const ICON: Record<string, typeof LayoutDashboard> = {
		passage: LayoutDashboard,
		overview: LayoutDashboard,
		timeline: ListTree,
		chat: Users,
		preview: MonitorPlay,
		changes: GitPullRequest,
		docs: FileText,
		screenshots: Images
	};
	const iconOf = (id: string) => ICON[id] ?? Puzzle;
	const isFresh = (id: string) => fresh.includes(id) && active !== id;

	function onKey(e: KeyboardEvent, i: number) {
		const n = tabs.length;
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
		onTab(tabs[to].id);
		document.getElementById(`panel-tab-${tabs[to].id}`)?.focus();
	}

	// The row scrolls sideways when the panel is narrow; keep the open tab in sight.
	let row = $state<HTMLElement>();
	$effect(() => {
		const tab = row?.querySelector<HTMLElement>(`[data-panel-tab="${CSS.escape(active)}"]`);
		if (!row || !tab) return;
		const box = row.getBoundingClientRect();
		const r = tab.getBoundingClientRect();
		if (r.left < box.left) row.scrollLeft -= box.left - r.left;
		else if (r.right > box.right) row.scrollLeft += r.right - box.right;
	});
</script>

{#if folded}
	<!-- Folded: a spine of the tabs as icons; any of them unfolds the panel onto it. -->
	<nav
		class="flex h-full w-12 shrink-0 flex-col items-center gap-0.5 bg-panel py-2"
		aria-label="The task's panel"
		data-panel-strip="folded"
	>
		<button
			type="button"
			class="grid size-9 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted/60 hover:text-foreground"
			title="Unfold the panel"
			aria-expanded="false"
			onclick={() => onFold(false)}
			data-panel-fold><PanelRightOpen class="size-4" aria-hidden="true" /></button
		>
		<span class="my-1 h-px w-6 bg-border" aria-hidden="true"></span>
		<div class="no-scrollbar flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto">
			{#each tabs as t (t.id)}
				{@const Icon = iconOf(t.id)}
				<button
					type="button"
					class="relative grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted/60 hover:text-foreground"
					title="Show {t.label}"
					aria-label="Show {t.label}{t.count ? `, ${t.count}` : ''}{isFresh(t.id)
						? ', something new'
						: ''}"
					onclick={() => onTab(t.id)}
					data-panel-tab={t.id}
					><Icon class="size-4" aria-hidden="true" />{#if isFresh(t.id)}<span
							class="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-sea"
							aria-hidden="true"
							data-fresh
						></span>{/if}</button
				>
			{/each}
		</div>
	</nav>
{:else}
	<nav
		class="flex h-10 shrink-0 items-stretch border-b bg-panel pl-2"
		aria-label="The task's panel"
		data-panel-strip="open"
	>
		<div
			bind:this={row}
			class="no-scrollbar flex min-w-0 flex-1 items-stretch overflow-x-auto"
			role="tablist"
			aria-label="Task"
		>
			{#each tabs as t, i (t.id)}
				{@const on = active === t.id}
				<button
					type="button"
					role="tab"
					id="panel-tab-{t.id}"
					aria-selected={on}
					aria-controls="panel-view"
					tabindex={on ? 0 : -1}
					class="-mb-px flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-2 text-[0.8125rem] whitespace-nowrap transition-colors outline-none focus-visible:bg-muted/70 {on
						? 'border-brass font-semibold text-foreground'
						: 'border-transparent text-muted-foreground hover:text-foreground'}"
					aria-label="{t.label}{t.count ? `, ${t.count}` : ''}{isFresh(t.id)
						? ', something new'
						: ''}"
					onclick={() => onTab(t.id)}
					onkeydown={(e) => onKey(e, i)}
					data-panel-tab={t.id}
					>{t.label}{#if t.count}<span
							class="text-[0.7rem] font-normal text-muted-foreground tabular-nums">{t.count}</span
						>{/if}{#if isFresh(t.id)}<span
							class="size-1.5 shrink-0 rounded-full bg-sea"
							aria-hidden="true"
							data-fresh
						></span>{/if}</button
				>
			{/each}
		</div>
		<div class="my-2 flex shrink-0 items-center gap-0.5 border-l px-1">
			<button
				type="button"
				class="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground"
				title={widened
					? 'Give the chat its room back'
					: 'Widen the panel, for a big preview or diff'}
				aria-label={widened ? 'Narrow the panel' : 'Widen the panel'}
				aria-pressed={widened}
				onclick={() => onWiden(!widened)}
				data-panel-widen
				>{#if widened}<Minimize2 class="size-3.5" aria-hidden="true" />{:else}<Maximize2
						class="size-3.5"
						aria-hidden="true"
					/>{/if}</button
			>
			<button
				type="button"
				class="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground"
				title="Fold the panel"
				aria-label="Fold the panel"
				aria-expanded="true"
				onclick={() => onFold(true)}
				data-panel-fold><PanelRightClose class="size-3.5" aria-hidden="true" /></button
			>
		</div>
	</nav>
{/if}
