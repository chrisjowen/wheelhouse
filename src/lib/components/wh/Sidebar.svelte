<script lang="ts">
	import NavSub from './NavSub.svelte';
	import { onMount } from 'svelte';
	import { GROUP_LABELS, type Section } from '$lib/nav';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { roll } from '$lib/motion';
	import { currentFleet } from '$lib/client/live.svelte';
	import { firstmateChat } from '$lib/client/chat.svelte';
	import { currentCrew } from '$lib/client/live.svelte';
	import { inPlay } from '$lib/bridge';
	import { install } from '$lib/client/install.svelte';
	import { page } from '$app/state';
	import { MonitorDown, PanelLeftClose, PanelLeftOpen, Puzzle, Settings } from '@lucide/svelte';
	import { sectionIcons as icons } from './navicons';

	/**
	 * The left-hand menu under the header, the bridge: the main sections (see mainSections) in
	 * their groups, Your Ship, Fleet (while the Fleet plugin is on) and Plugins, each under its
	 * heading and each section with an icon: Firstmate marked while it works, Crew (while any is
	 * open) with its open discussions, the Harbor with the work in play, Second Mates with how
	 * many there are, Ship Decisions with its count of open questions, Fleet's Activity marked
	 * Soon, then the plugins' own pages, each with the icon its manifest names (an SVG drawn in
	 * the menu's ink, like the sections', any other image in its own colours), else a puzzle
	 * piece, and the count it reports, and Plugins. At its foot, Settings, and Install
	 * Wheelhouse while the browser offers it (lib/client/install.svelte.ts).
	 * It folds to an icon rail (with tooltips) from its own button or Cmd/Ctrl+B,
	 * remembered in this browser; `<html data-nav="rail">` holds the folded state so the
	 * first paint is already right (see app.html). Narrow screens leave it out: the
	 * menu drawer (NavDrawer) carries the sections there.
	 */
	let {
		sections,
		decisionsOpen = 0,
		fill = false
	}: {
		sections: Section[];
		decisionsOpen?: number;
		/** The page fills the viewport, so the menu takes its row's height instead of sticking. */
		fill?: boolean;
	} = $props();

	const fleet = $derived(currentFleet());
	const mates = $derived(fleet?.secondMates ?? []);
	const playing = $derived((fleet?.tasks ?? []).filter(inPlay).length);
	const discussions = $derived(currentCrew()?.discussions.length ?? 0);
	const countOf = (s: Section) =>
		s.key === 'decisions'
			? decisionsOpen
			: s.key === 'harbour'
				? playing
				: s.key === 'crew'
					? discussions
					: s.key === 'secondmates'
						? mates.length
						: s.key
							? 0
							: (s.badge ?? 0);
	const settingsOn = $derived(
		page.url.pathname === '/settings' || page.url.pathname.startsWith('/settings/')
	);
	let rail = $state(false);
	onMount(() => {
		rail = document.documentElement.dataset.nav === 'rail';
	});
	function toggleRail() {
		rail = !rail;
		if (rail) document.documentElement.dataset.nav = 'rail';
		else delete document.documentElement.dataset.nav;
		try {
			localStorage.setItem('wheelhouse-nav', rail ? 'rail' : 'full');
		} catch {
			// storage unavailable; the choice lasts for this page only
		}
	}
	const mac = $derived(
		typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
	);
	const shortcut = $derived(mac ? '⌘B' : 'Ctrl+B');

	// Cmd/Ctrl+B folds the menu, except inside a terminal, where Ctrl+B is tmux's.
	function onkeydown(e: KeyboardEvent) {
		if (e.key.toLowerCase() !== 'b' || e.shiftKey || e.altKey) return;
		if (!(mac ? e.metaKey : e.ctrlKey)) return;
		if ((e.target as HTMLElement | null)?.closest?.('.xterm')) return;
		e.preventDefault();
		toggleRail();
	}
</script>

<svelte:window {onkeydown} />

{#snippet tip(label: string)}
	<Tooltip.Content side="right" sideOffset={8}>{label}</Tooltip.Content>
{/snippet}

<aside
	class="sidebar z-20 hidden shrink-0 flex-col border-r bg-nav md:flex {fill
		? 'min-h-0'
		: 'sticky top-15 h-[calc(100dvh-3.75rem)] self-start'}"
	aria-label="Menu"
>
	<nav
		class="no-scrollbar flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pt-5 pb-3"
		aria-label="Main"
	>
		{#each sections as s, i (s.href)}
			{@const Icon = s.key ? icons[s.key] : Puzzle}
			{@const count = countOf(s)}
			{@const strong = s.key === 'decisions'}
			{@const needsYou = s.key === 'firstmate' && firstmateChat.needsYou}
			{@const working = s.key === 'firstmate' && !needsYou && firstmateChat.atWork}
			{#if s.group !== sections[i - 1]?.group}
				{#if s.group === 'plugins'}<div
						class="mx-3 mt-3 mb-1 border-t"
						aria-hidden="true"
					></div>{/if}
				<p class="mono-label px-3 pb-2 {i ? 'pt-4' : ''}" aria-hidden="true" data-group={s.group}>
					{GROUP_LABELS[s.group]}
				</p>
			{/if}
			{#if s.soon}
				<Tooltip.Root disabled={!rail}>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<span
								{...props}
								class="nav-item cursor-default opacity-60"
								aria-disabled="true"
								data-soon="true"
							>
								<Icon class="size-[1.1rem] shrink-0" strokeWidth={1.75} aria-hidden="true" />
								<span class="nav-label flex-1 truncate">{s.label}</span>
								<span
									class="nav-label rounded border px-1.5 font-mono text-[0.6rem] leading-4 tracking-wide text-muted-foreground uppercase"
									>Soon</span
								>
							</span>
						{/snippet}
					</Tooltip.Trigger>
					{@render tip(`${s.label} · coming soon`)}
				</Tooltip.Root>
			{:else}
				<Tooltip.Root disabled={!rail}>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<a
								{...props}
								href={s.href}
								class="nav-item"
								aria-current={s.on ? (s.children?.some((c) => c.on) ? 'true' : 'page') : undefined}
								aria-label={count
									? `${s.label}, ${count} ${strong || s.key === 'crew' ? 'open' : s.key === 'harbour' ? 'in play' : ''}`.trim()
									: needsYou
										? `${s.label}, waiting on you`
										: working
											? `${s.label}, working`
											: undefined}
							>
								<span class="relative shrink-0">
									{#if s.icon && /\.svg(\?|$)/.test(s.icon)}<span
											class="plugin-icon block size-[1.1rem] bg-current"
											style:--icon="url('{s.icon}')"
											aria-hidden="true"
										></span>{:else if s.icon}<img
											src={s.icon}
											alt=""
											class="block size-[1.1rem] object-contain"
										/>{:else}<Icon
											class="size-[1.1rem]"
											strokeWidth={1.75}
											aria-hidden="true"
										/>{/if}
									{#if count && strong}<span
											class="nav-dot absolute -top-0.5 -right-0.5 size-2 rounded-full bg-sea ring-2 ring-nav"
											aria-hidden="true"
										></span>{/if}
								</span>
								<span class="nav-label flex-1 truncate">{s.label}</span>
								{#if needsYou}<span class="nav-label nav-working nav-needs" aria-hidden="true"
										>Needs you</span
									>{:else if working}<span class="nav-label nav-working" aria-hidden="true"
										>Working</span
									>{/if}
								{#if count}<span
										class="nav-label tabular overflow-hidden {strong
											? 'rounded-full bg-sea/15 px-1.5 text-xs leading-5 font-medium text-sea'
											: 'font-mono text-[0.72rem] text-muted-foreground'}"
										aria-hidden="true"
										>{#key count}<span class="inline-block" in:roll>{count}</span>{/key}</span
									>{/if}
							</a>
						{/snippet}
					</Tooltip.Trigger>
					{@render tip(
						count
							? `${s.label} · ${count} ${strong || s.key === 'crew' ? 'open' : s.key === 'harbour' ? 'in play' : ''}`.trim()
							: s.label
					)}
				</Tooltip.Root>
			{/if}
			{#if s.children}<NavSub pages={s.children} label="{s.label} pages" />{/if}
		{/each}
	</nav>

	<div class="flex flex-col gap-1 border-t p-3">
		<Tooltip.Root disabled={!rail}>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<a
						{...props}
						href="/settings"
						class="nav-item"
						aria-current={settingsOn ? 'page' : undefined}
						data-testid="menu-settings"
					>
						<Settings class="size-[1.1rem] shrink-0" strokeWidth={1.75} aria-hidden="true" />
						<span class="nav-label flex-1">Settings</span>
					</a>
				{/snippet}
			</Tooltip.Trigger>
			{@render tip('Settings')}
		</Tooltip.Root>
		{#if install.available}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<button
							{...props}
							class="nav-item w-full"
							onclick={() => void install.install()}
							aria-label="Install Wheelhouse"
						>
							<MonitorDown class="size-[1.1rem] shrink-0" strokeWidth={1.75} />
							<span class="nav-label flex-1 text-left">Install Wheelhouse</span>
						</button>
					{/snippet}
				</Tooltip.Trigger>
				{@render tip('Install Wheelhouse as an app')}
			</Tooltip.Root>
		{/if}
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<button
						{...props}
						class="nav-item w-full"
						onclick={toggleRail}
						aria-label={rail ? 'Expand the menu' : 'Collapse the menu'}
						aria-expanded={!rail}
					>
						{#if rail}<PanelLeftOpen
								class="size-[1.1rem] shrink-0"
								strokeWidth={1.75}
							/>{:else}<PanelLeftClose class="size-[1.1rem] shrink-0" strokeWidth={1.75} />{/if}
						<span class="nav-label flex-1 text-left">Collapse</span>
						<kbd class="nav-label font-sans text-xs text-muted-foreground">{shortcut}</kbd>
					</button>
				{/snippet}
			</Tooltip.Trigger>
			{@render tip(`${rail ? 'Expand' : 'Collapse'} the menu · ${shortcut}`)}
		</Tooltip.Root>
	</div>
</aside>

<style>
	/* A plugin's SVG icon, as a stencil: it takes the menu's ink and its states. */
	.plugin-icon {
		mask: var(--icon) center / contain no-repeat;
	}
</style>
