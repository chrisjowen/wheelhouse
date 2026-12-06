<script lang="ts">
	import { ArrowRight, X } from '@lucide/svelte';
	import {
		kindStyle,
		knowledgeMap,
		neighbours,
		type KnowledgeGraph,
		type MapRel
	} from '$lib/knowledge-portal';
	import { portalHref, type PortalOverview, type PortalResult } from '$lib/portal';
	import KindMark from '$lib/components/wh/knowledge-portal/KindMark.svelte';
	import SystemMap from '$lib/components/wh/knowledge-portal/SystemMap.svelte';

	/**
	 * The map: every service and datastore the team's knowledge holds, a lane per repository, and
	 * what calls and depends on what. Pick a system to see what it reaches and what reaches it.
	 */
	let { data } = $props();
	const team = $derived(data.team as string);
	const result = $derived(data.overview as PortalResult<PortalOverview> | null);
	const o = $derived(result?.ok ? result.value : null);
	const graph = $derived(data.graph as Promise<KnowledgeGraph | null>);
	let selected = $state<string | null>(null);
	let calls = $state(true);
	let depends = $state(true);
	const rels = $derived([
		...(calls ? ['calls'] : []),
		...(depends ? ['depends_on'] : [])
	] as MapRel[]);
</script>

<svelte:head><title>Map · {o ? o.team.name : 'Knowledge'} · Wheelhouse</title></svelte:head>

{#await graph}
	<div class="mt-6 h-96 animate-pulse rounded-lg bg-muted/60" aria-label="Drawing the map"></div>
{:then g}
	{#if !g}
		<p class="mt-6 max-w-prose text-sm text-muted-foreground">
			The map reads the team’s knowledge through this ship’s access to it, which only the team’s
			members have.
		</p>
	{:else}
		{@const m = knowledgeMap(g)}
		{@const pick = selected ? m.nodes.find((n) => n.id === selected) : null}
		{@const nb = pick
			? neighbours({ ...m, edges: m.edges.filter((e) => rels.includes(e.rel)) }, pick.id)
			: null}
		<div class="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
			<span class="text-muted-foreground">{m.nodes.length} systems · {m.lanes.length} lanes</span>
			<label class="inline-flex items-center gap-1.5">
				<input type="checkbox" bind:checked={calls} class="accent-[var(--gold)]" />
				<svg width="26" height="8" aria-hidden="true"
					><line
						x1="0"
						y1="4"
						x2="26"
						y2="4"
						stroke="var(--muted-foreground)"
						stroke-width="1.5"
					/></svg
				>Calls
			</label>
			<label class="inline-flex items-center gap-1.5">
				<input type="checkbox" bind:checked={depends} class="accent-[var(--gold)]" />
				<svg width="26" height="8" aria-hidden="true"
					><line
						x1="0"
						y1="4"
						x2="26"
						y2="4"
						stroke="var(--muted-foreground)"
						stroke-width="1.5"
						stroke-dasharray="5 4"
					/></svg
				>Depends on
			</label>
			<span class="ml-auto inline-flex items-center gap-3 text-xs text-muted-foreground">
				{#each ['service', 'datastore'] as k (k)}<span class="inline-flex items-center gap-1.5"
						><span class="size-2 rounded-full" style="background: {kindStyle(k).tone}"
						></span>{kindStyle(k).many}</span
					>{/each}
			</span>
		</div>

		<aside
			class="mt-3 flex min-h-14 flex-wrap items-stretch rounded-lg border bg-card"
			aria-live="polite"
			data-testid="map-card"
		>
			{#if pick && nb}
				<div class="flex min-w-0 items-center gap-3 px-4 py-2.5 sm:w-64 sm:border-r sm:border-hair">
					<KindMark type={pick.type} />
					<div class="min-w-0 flex-1">
						<p class="truncate font-medium" title={pick.title}>{pick.name}</p>
						<p class="truncate text-xs text-muted-foreground">
							{kindStyle(pick.type).one} · {m.lanes[pick.lane]?.label}
						</p>
					</div>
				</div>
				{#each [['Reaches', nb.reaches], ['Reached by', nb.reachedBy]] as const as [label, list] (label)}
					<div
						class="min-w-0 flex-1 basis-56 border-t border-hair px-4 py-2.5 sm:border-t-0 sm:border-r"
					>
						<p class="mono-label">{label} <span class="font-mono">{list.length}</span></p>
						{#if list.length}
							<ul class="mt-1.5 flex flex-wrap gap-1.5">
								{#each list as n, j (j)}
									<li>
										<button
											class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs hover:border-gold/60"
											onclick={() => (selected = n.id)}
											><span
												class="size-1.5 rounded-full"
												style="background: {kindStyle(n.type).tone}"
											></span>{n.name}</button
										>
									</li>
								{/each}
							</ul>
						{:else}
							<p class="mt-1 text-xs text-muted-foreground">Nothing filed.</p>
						{/if}
					</div>
				{/each}
				<div class="flex items-center gap-3 border-t border-hair px-4 py-2.5 sm:border-t-0">
					<a
						class="inline-flex items-center gap-1 text-sm text-gold hover:underline"
						href={portalHref(team, pick.id)}>Open<ArrowRight class="size-3.5" /></a
					>
					<button
						class="text-muted-foreground hover:text-foreground"
						aria-label="Clear"
						onclick={() => (selected = null)}><X class="size-4" /></button
					>
				</div>
			{:else}
				<p class="self-center px-4 py-2.5 text-sm text-muted-foreground">
					Pick a system to see what it reaches and what reaches it.
				</p>
			{/if}
		</aside>
		<div class="mt-3 min-w-0 rounded-lg border bg-card p-2">
			<SystemMap map={m} {team} {selected} {rels} onselect={(id) => (selected = id)} />
		</div>
	{/if}
{/await}
