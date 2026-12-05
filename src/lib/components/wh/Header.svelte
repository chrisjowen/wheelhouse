<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { currentFleet, currentHealth, live } from '$lib/client/live.svelte';
	import type { SlotEntry } from '$lib/plugins/types';
	import BarePanel from '$lib/components/wh/plugins/BarePanel.svelte';
	import { needsYou } from '$lib/harbour';
	import { Popover } from 'bits-ui';
	import { statsByProject } from '$lib/picker';
	import { projectLabels } from '$lib/projectnames';
	import { aliases } from '$lib/client/aliases.svelte';
	import { chatThreads } from '$lib/client/chatthreads.svelte';
	import { topicName, UNSORTED } from '$lib/chat/topics';
	import ProjectList from './ProjectList.svelte';
	import Sheet from './Sheet.svelte';
	import { phone } from '$lib/client/phone.svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { Button } from '$lib/components/ui/button';
	import {
		Anchor,
		ArrowLeft,
		AudioLines,
		ChevronDown,
		Gauge,
		Moon,
		Settings,
		Sun
	} from '@lucide/svelte';
	import { clock } from '$lib/format';
	import { homeLabel } from '$lib/bridge';
	import NotificationsPane from './bell/NotificationsPane.svelte';
	import UpdateMenu from './UpdateMenu.svelte';
	import MenuButton from './MenuButton.svelte';
	import NotificationsBell from './bell/NotificationsBell.svelte';
	import TeamChip from './knowledge/TeamChip.svelte';
	import NavDrawer from './NavDrawer.svelte';
	import { navDrawer } from '$lib/client/navdrawer.svelte';
	import type { Section } from '$lib/nav';
	import type { InboxView } from '$lib/inbox';
	import { calls } from '$lib/client/calls.svelte';
	import { liveCall } from '$lib/client/livecall.svelte';
	import type { AllowanceWindow } from '$lib/types';

	/**
	 * The bar across the top: the logo beside the name of the Firstmate home it watches,
	 * the ship's status, the project switcher, Wheelhouse's updates, the bell and the
	 * light/dark switch. The main sections live in the left-hand menu (Sidebar); on a
	 * phone, where that menu is left out, the header keeps only the menu button
	 * (MenuButton), the logo and the bell, and the sections, the project switcher and
	 * the rest are in the menu drawer (NavDrawer) the button opens. On a cloud
	 * machine opened through Wheelhouse Cloud, a link leads back to Fleetyard, where the
	 * captain's Firstmates are managed.
	 *
	 * Live opens Live mode (when the `discussion` feature is on), a quiet screen
	 * of its own for talking things through; while a call is on and the captain
	 * has stepped out to the app, it says so and brings the call back. The
	 * unseen count is the one count of calls: those waiting on the captain that
	 * have not been on screen yet; selecting it brings the first of them forward.
	 */
	let {
		dark,
		onToggleTheme,
		atRisk = null,
		indicators = [],
		sections = [],
		decisionsOpen = 0
	}: {
		dark: boolean;
		onToggleTheme: (e?: MouseEvent) => void;
		atRisk?: AllowanceWindow | null;
		/** Fleet plugins' small header indicators. */
		indicators?: SlotEntry[];
		/** The main sections, for a phone's menu drawer. */
		sections?: Section[];
		/** Questions waiting on the captain, for a phone's menu drawer. */
		decisionsOpen?: number;
	} = $props();

	const unseen = $derived(calls.unseen(live.now, page.data.inbox as InboxView | undefined));
	/** The first call not seen yet, brought forward in On deck. */
	function showUnseen() {
		const first = unseen[0];
		if (!first) return;
		if (page.url.pathname !== '/') void goto('/');
		calls.bringForward(first.id);
	}

	// Live mode: start a call, or go back to the one on.
	const token = $derived((page.data.sessionToken as string | undefined) ?? '');
	function openLive() {
		if (liveCall.on) liveCall.stepIn();
		else void liveCall.start(token);
	}

	const fleetyard = $derived((page.data.fleetyard as string | null | undefined) ?? null);
	// The team this ship works for, while it reaches a team's knowledge (Fleet → Knowledge).
	const knowledgeTeam = $derived(
		(page.data.knowledgeTeam as
			| {
					team: { slug: string; name: string; role: string };
					teams: { slug: string; name: string; role: string }[];
			  }
			| null
			| undefined) ?? null
	);
	const fleet = $derived(currentFleet());
	const health = $derived(currentHealth());
	const sup = $derived(health?.supervisor);
	// The Firstmate home this Wheelhouse watches, by its own name, beside the logo.
	const home = $derived(homeLabel(health?.firstmate.home));
	const projects = $derived(fleet?.projects ?? []);
	const stats = $derived(statsByProject(projects, fleet?.tasks ?? [], live.now));
	// The project picker: a search, then pinned, most active and the rest (ProjectList),
	// in a popover, or on a phone a sheet from the bottom of the screen.
	let pickerOpen = $state(false);
	let picker = $state<ReturnType<typeof ProjectList> | null>(null);

	// Project scope lives in the URL (?project=); a task page shows its own project, and a
	// project's own pages (/projects/<id>/…) theirs. On the home page the chat's threads
	// that are not projects (a topic, or Unsorted) are offered too, as `thread:<topic>`
	// (?thread=), with how many messages each project and topic has in the chat.
	const onHome = $derived(page.url.pathname === '/');
	const THREAD = 'thread:';
	const topics = $derived(
		onHome
			? chatThreads.rows
					.filter((r) => !r.project)
					.map((r) => ({ id: `${THREAD}${r.topic}`, name: r.name, hue: r.hue }))
			: []
	);
	const chatCounts = $derived(
		onHome
			? new Map(chatThreads.rows.map((r) => [r.project ? r.topic : `${THREAD}${r.topic}`, r.count]))
			: undefined
	);
	const threadRow = (id: string) =>
		chatThreads.rows.find((r) => !r.project && `${THREAD}${r.topic}` === id);
	const taskId = $derived(page.url.pathname.match(/^\/tasks\/([^/]+)/)?.[1] ?? null);
	const projectId = $derived(page.url.pathname.match(/^\/projects\/([^/]+)/)?.[1] ?? null);
	const current = $derived.by(() => {
		const t = onHome ? page.url.searchParams.get('thread') : null;
		if (t) return `${THREAD}${t}`;
		const q = page.url.searchParams.get('project');
		if (q) return q;
		if (projectId) return decodeURIComponent(projectId);
		if (taskId) {
			const id = decodeURIComponent(taskId);
			return fleet?.tasks.find((t) => t.id === id)?.projectId ?? 'all';
		}
		return 'all';
	});
	const needCount = (pid: string) =>
		pid.startsWith(THREAD)
			? (threadRow(pid)?.needs ?? 0)
			: (fleet?.tasks ?? []).filter((t) => (pid === 'all' || t.projectId === pid) && needsYou(t))
					.length;
	const currentName = $derived.by(() => {
		if (current === 'all') return 'All projects';
		if (current.startsWith(THREAD)) {
			const topic = current.slice(THREAD.length);
			return threadRow(current)?.name ?? (topic === UNSORTED ? 'Unsorted' : topicName(topic));
		}
		return projects.find((p) => p.id === current)?.name ?? current;
	});
	// The trigger shows the project's own part (or friendly name), its group prefix muted.
	const currentLabel = $derived(
		current === 'all' || current.startsWith(THREAD)
			? null
			: (projectLabels(projects, aliases.names).get(current) ?? null)
	);

	// Picking a project scopes the page you are on. On the Harbour (and a project's own
	// pages) it opens that project's page, or the Harbour for all projects; the Passage and
	// Radar charts stay and narrow to it; elsewhere it scopes the home page's rail.
	function pick(id: string) {
		// Picked from a phone's menu drawer: the drawer closes behind the new page.
		navDrawer.leave();
		if (id.startsWith(THREAD)) {
			goto(`/?thread=${encodeURIComponent(id.slice(THREAD.length))}`);
			return;
		}
		const harbour = page.url.pathname === '/harbour' || projectId;
		const view = harbour ? page.url.searchParams.get('view') : null;
		if (harbour && view !== 'passage' && view !== 'radar') {
			goto(id === 'all' ? '/harbour' : `/projects/${encodeURIComponent(id)}`);
			return;
		}
		const base = harbour ? '/harbour' : '/';
		const q = [
			id !== 'all' ? `project=${encodeURIComponent(id)}` : null,
			view ? `view=${encodeURIComponent(view)}` : null
		].filter(Boolean);
		goto(q.length ? `${base}?${q.join('&')}` : base);
	}

	const watch = $derived(
		!sup?.available
			? { dot: 'bg-muted-foreground', label: 'Firstmate unknown' }
			: sup.onWatch
				? { dot: 'bg-success', label: 'Firstmate on watch' }
				: sup.onWatch === false
					? { dot: 'bg-danger', label: 'Firstmate off watch' }
					: { dot: 'bg-warning', label: 'Firstmate unclear' }
	);
</script>

{#snippet pickerTrigger()}
	{#if currentLabel?.group && currentLabel.label !== currentLabel.full}
		<span class="project-name" title={currentLabel.full}>
			<span class="project-prefix">{currentLabel.group} ›</span><span class="truncate"
				>{currentLabel.label}</span
			>
		</span>
	{:else}
		<span class="truncate" title={currentName}>{currentLabel?.label ?? currentName}</span>
	{/if}
	<span class="flex items-center gap-1.5">
		{#if needCount(current)}
			<span
				class="tabular rounded-full bg-sea px-1.5 text-xs leading-4 font-medium text-on-accent"
				aria-label="{needCount(current)} need you">{needCount(current)}</span
			>
		{/if}
		<ChevronDown class="size-4 text-muted-foreground" />
	</span>
{/snippet}

{#snippet projectList()}
	<ProjectList
		bind:this={picker}
		{projects}
		{stats}
		{current}
		{needCount}
		{topics}
		counts={chatCounts}
		onpick={(id) => {
			pickerOpen = false;
			pick(id);
		}}
	/>
{/snippet}

{#snippet unseenCount()}
	{#if unseen.length}
		<button
			type="button"
			class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-muted-foreground hover:bg-muted/60 hover:text-foreground max-md:min-h-11"
			title="Calls waiting on you that you haven’t seen yet; nothing else is counted"
			aria-label="{unseen.length} {unseen.length === 1
				? 'call'
				: 'calls'} not seen yet: show the first"
			onclick={showUnseen}
			data-unseen-count
			><span class="size-1.5 rounded-full bg-gold" aria-hidden="true"></span><span
				class="text-foreground tabular-nums">{unseen.length}</span
			><span class="hidden sm:inline">unseen</span></button
		>
	{/if}
{/snippet}

{#snippet liveButton()}
	<button
		type="button"
		class="flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors max-md:h-11 {liveCall.on
			? 'border-sea/60 bg-sea/10 text-sea'
			: 'text-foreground hover:border-gold/50'}"
		title={liveCall.on
			? 'Back to Live mode: your call is still on'
			: 'Live mode: talk things through with a discussion crew member while Firstmate keeps the watch'}
		onclick={openLive}
		data-header-live={liveCall.on ? 'on' : 'off'}
		><AudioLines class="size-4" aria-hidden="true" />{#if liveCall.on}<span
				class="size-1.5 rounded-full bg-sea"
				aria-hidden="true"
			></span>Back to Live{:else}Live{/if}</button
	>
{/snippet}

{#snippet themeButton(cls: string)}
	<Button
		variant="ghost"
		size="icon-sm"
		onclick={onToggleTheme}
		aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
		class={cls}
	>
		{#if dark}<Sun />{:else}<Moon />{/if}
	</Button>
{/snippet}

{#snippet desktopPicker()}
	<Popover.Root bind:open={pickerOpen}>
		<Popover.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					variant="outline"
					size="sm"
					class="h-9 max-w-44 min-w-0 justify-between gap-2 bg-card/60 font-medium sm:max-w-none sm:min-w-46"
					aria-label="Project: {currentName}"
				>
					{@render pickerTrigger()}
				</Button>
			{/snippet}
		</Popover.Trigger>
		<Popover.Portal>
			<Popover.Content
				align="end"
				sideOffset={4}
				class="z-50 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-md bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10"
				onOpenAutoFocus={(e) => {
					e.preventDefault();
					picker?.focus();
				}}
			>
				{@render projectList()}
			</Popover.Content>
		</Popover.Portal>
	</Popover.Root>
{/snippet}

<header class="sticky top-0 z-30 border-b bg-header">
	<div class="flex h-15 items-center gap-3 px-3 max-md:h-14 sm:gap-5 sm:px-5">
		<MenuButton />
		<NotificationsBell />
		<a
			href="/"
			class="flex shrink-0 items-center gap-2.5 font-logo text-[1.2rem] font-bold tracking-tight max-md:min-h-11"
			aria-label="Wheelhouse"
		>
			<span class="logo-mark"><Anchor class="size-5" aria-hidden="true" /></span><span
				class="hidden sm:inline">Wheelhouse</span
			>
		</a>
		{#if home}<span
				class="home-tag hidden md:inline-block"
				title="Firstmate home: {health?.firstmate.home}">{home}</span
			>{/if}
		{#if fleetyard}
			<a
				href={fleetyard}
				class="flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-card/60 px-2.5 py-1 text-sm font-medium text-foreground hover:bg-muted/60 max-md:min-h-11"
				title="Back to Fleetyard, where your Firstmates are managed"
				data-fleetyard><ArrowLeft class="size-3.5" aria-hidden="true" />Fleetyard</a
			>
		{/if}
		{#if knowledgeTeam}<TeamChip team={knowledgeTeam.team} teams={knowledgeTeam.teams} />{/if}

		<div class="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
			{#each indicators as e (e.key)}<BarePanel entry={e} />{/each}
			{#if atRisk}
				<a
					href="/headroom"
					class="hidden items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-3 py-1 text-xs font-medium text-warning md:flex"
				>
					<Gauge class="size-3.5" aria-hidden="true" />
					{atRisk.label}: {atRisk.percentLeft}% left, {atRisk.runsOutAt
						? `may run out at ${clock(atRisk.runsOutAt)}`
						: 'may run out before it resets'}
				</a>
			{/if}
			<Tooltip.Root>
				<Tooltip.Trigger
					class="hidden cursor-default items-center gap-2 text-sm text-foreground md:flex"
				>
					<span class="size-2 rounded-full {watch.dot}" aria-hidden="true"></span>{watch.label}
				</Tooltip.Trigger>
				<Tooltip.Content class="max-w-xs">
					{#if sup?.onWatch}
						Firstmate is running and reading its inbox.
					{:else}
						{sup?.reason ?? 'Firstmate’s readiness is unknown.'}
					{/if}
					{#if health?.firstmate.version}
						Firstmate {health.firstmate.version}{health.firstmate.compatible
							? ', compatible'
							: ', not compatible'}.
					{/if}
				</Tooltip.Content>
			</Tooltip.Root>

			{#if phone.current}
				<!-- A phone's project switcher is in the menu drawer, which opens the picker as a sheet. -->
				<NavDrawer {sections} {decisionsOpen}>
					{#snippet scope()}
						<Button
							variant="outline"
							size="sm"
							class="h-11 w-full min-w-0 justify-between gap-2 bg-card/60 font-medium"
							aria-label="Project: {currentName}"
							aria-haspopup="dialog"
							onclick={() => (pickerOpen = true)}>{@render pickerTrigger()}</Button
						>
					{/snippet}
				</NavDrawer>
				<!-- The keyboard stays down until the search is tapped: the list is what a phone needs. -->
				<Sheet bind:open={pickerOpen} title="Projects" onOpenAutoFocus={(e) => e.preventDefault()}>
					{@render projectList()}
				</Sheet>
			{:else}
				{@render desktopPicker()}
			{/if}
			{@render unseenCount()}
			{@render liveButton()}

			<!-- A phone keeps only the bell at its top right. -->
			<div class="hidden md:contents">
				<UpdateMenu />
			</div>
			<NotificationsPane />
			<Button
				variant="ghost"
				size="icon-sm"
				href="/settings"
				aria-label="Settings"
				aria-current={page.url.pathname.startsWith('/settings') ? 'page' : undefined}
				class="hidden md:inline-flex"
			>
				<Settings />
			</Button>
			{@render themeButton('hidden md:inline-flex')}
		</div>
	</div>
</header>
