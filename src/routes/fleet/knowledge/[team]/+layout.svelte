<script lang="ts">
	import { ExternalLink, Settings2 } from '@lucide/svelte';
	import { page } from '$app/state';
	import type { PortalOverview, PortalResult } from '$lib/portal';

	/**
	 * A team's knowledge, as a dev portal of its own inside Wheelhouse: the team's name, its pages
	 * (Home, Catalogue, Map and Ask) as tabs, and the setup and the full portal on Fleetyard aside.
	 */
	let { data, children } = $props();
	const team = $derived(data.team as string);
	const result = $derived(data.overview as PortalResult<PortalOverview> | null);
	const o = $derived(result?.ok ? result.value : null);
	const base = $derived(`/fleet/knowledge/${encodeURIComponent(team)}`);
	const total = $derived(o?.counts.reduce((n, c) => n + c.n, 0) ?? 0);
	const tabs = $derived([
		{ href: base, label: 'Home' },
		{ href: `${base}/catalog`, label: 'Catalogue' },
		{ href: `${base}/map`, label: 'Map' },
		{ href: `${base}/ask`, label: 'Ask' }
	]);
	const path = $derived(page.url.pathname.replace(/\/$/, ''));
	// A record's page is part of the catalogue.
	const on = (href: string) =>
		href === base
			? path === base
			: href === `${base}/catalog`
				? path === href || (path.startsWith(`${base}/`) && !tabs.some((t) => t.href === path))
				: path === href;
</script>

<header class="mt-1 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
	<div class="min-w-0">
		<p class="mono-label">Fleet · Knowledge</p>
		<h1 class="mt-1.5 text-[2.1rem] leading-tight" data-testid="knowledge-team-title">
			{o ? o.team.name : team}
			<em class="text-gold">knowledge</em>
		</h1>
		{#if o}
			<p class="mt-0.5 text-sm text-muted-foreground">
				{total} things known{o.team.access === 'viewer' ? ' · reading as a company Viewer' : ''}
			</p>
		{/if}
	</div>
	<div class="flex flex-wrap items-center gap-2 text-sm">
		<a
			class="inline-flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5 text-muted-foreground hover:text-foreground"
			href="/fleet/knowledge"><Settings2 class="size-3.5" aria-hidden="true" />Setup &amp; teams</a
		>
		{#if o?.team.portal}
			<a
				class="inline-flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5 text-muted-foreground hover:text-foreground"
				href={o.team.portal}
				target="_blank"
				rel="noreferrer">Fleetyard<ExternalLink class="size-3.5" aria-hidden="true" /></a
			>
		{/if}
	</div>
</header>

<nav
	class="-mx-1 mt-5 flex gap-1 overflow-x-auto border-b border-hair px-1"
	aria-label="{o ? o.team.name : team} knowledge"
>
	{#each tabs as t (t.href)}
		<a
			href={t.href}
			class={[
				'-mb-px shrink-0 border-b-2 px-3 py-2 text-sm',
				on(t.href)
					? 'border-gold font-medium text-foreground'
					: 'border-transparent text-muted-foreground hover:text-foreground'
			]}
			aria-current={on(t.href) ? 'page' : undefined}>{t.label}</a
		>
	{/each}
</nav>

{#if result && !result.ok}
	<p class="mt-6 max-w-prose text-sm" role="alert" data-testid="portal-error">
		{result.message}
	</p>
{/if}
{@render children()}
