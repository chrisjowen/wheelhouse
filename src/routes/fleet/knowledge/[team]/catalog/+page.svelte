<script lang="ts">
	import { Search } from '@lucide/svelte';
	import {
		catalog,
		kindStyle,
		apiLabel,
		splitTitle,
		type CatalogEntry,
		type KnowledgeGraph
	} from '$lib/knowledge-portal';
	import { portalHref, type PortalOverview, type PortalResult } from '$lib/portal';
	import KindMark from '$lib/components/wh/knowledge-portal/KindMark.svelte';

	/**
	 * The catalogue: every record the team's knowledge holds, as cards, filtered by kind or by
	 * words. Each card says what it is in a line, who owns it, where its code lives and what it
	 * belongs to; an API leads with its method.
	 */
	let { data } = $props();
	const team = $derived(data.team as string);
	const result = $derived(data.overview as PortalResult<PortalOverview> | null);
	const o = $derived(result?.ok ? result.value : null);
	const graph = $derived(data.graph as Promise<KnowledgeGraph | null>);
	const kind = $derived(data.kind as string);
	const base = $derived(`/fleet/knowledge/${encodeURIComponent(team)}`);
	let words = $state('');

	const matches = (e: CatalogEntry, w: string) =>
		!w ||
		`${e.title} ${e.id} ${e.owner?.title ?? ''} ${e.repo?.title ?? ''}`
			.toLowerCase()
			.includes(w.toLowerCase().trim());
	const gaps = $derived(new Map((o?.notKnown ?? []).map((n) => [n.id, n.notKnown])));
</script>

<svelte:head><title>Catalogue · {o ? o.team.name : 'Knowledge'} · Wheelhouse</title></svelte:head>

{#await graph}
	<div class="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
		{#each Array(6) as _, i (i)}<div class="h-32 animate-pulse rounded-lg bg-muted/60"></div>{/each}
	</div>
{:then g}
	{#if !g}
		<p class="mt-6 max-w-prose text-sm text-muted-foreground" data-testid="catalog-none">
			The catalogue reads the team’s knowledge through this ship’s access to it, which only the
			team’s members have. Ask a question instead, or open the team’s portal on Fleetyard.
		</p>
	{:else}
		{@const all = catalog(g)}
		{@const kinds = [...new Set(all.map((e) => e.type))]}
		{@const shown = all.filter((e) => (!kind || e.type === kind) && matches(e, words))}
		{@const total = o?.counts.reduce((n, c) => n + c.n, 0) ?? all.length}
		<div class="mt-5 flex flex-wrap items-center gap-2" data-testid="catalog-kinds">
			<a
				href="{base}/catalog"
				class={[
					'rounded-full border px-3 py-1 text-xs',
					!kind
						? 'border-gold bg-gold/10 text-foreground'
						: 'bg-card text-muted-foreground hover:text-foreground'
				]}
				aria-current={!kind ? 'true' : undefined}>All <span class="font-mono">{all.length}</span></a
			>
			{#each kinds as k (k)}
				<a
					href="{base}/catalog?kind={encodeURIComponent(k)}"
					class={[
						'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs',
						kind === k
							? 'border-gold bg-gold/10 text-foreground'
							: 'bg-card text-muted-foreground hover:text-foreground'
					]}
					aria-current={kind === k ? 'true' : undefined}
					><span class="size-2 rounded-full" style="background: {kindStyle(k).tone}"
					></span>{kindStyle(k).many}
					<span class="font-mono">{all.filter((e) => e.type === k).length}</span></a
				>
			{/each}
			<label class="relative ml-auto w-full sm:w-64">
				<span class="sr-only">Filter by words</span>
				<Search
					class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
					aria-hidden="true"
				/>
				<input
					bind:value={words}
					placeholder="Filter by name, owner, repo"
					class="h-8 w-full rounded-md border border-input bg-card pr-2 pl-8 text-sm"
				/>
			</label>
		</div>
		{#if total > all.length}
			<p class="mt-2 text-xs text-muted-foreground">
				{all.length} of {total} records: the rest are in the team’s portal on Fleetyard.
			</p>
		{/if}

		<ul class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="catalog">
			{#each shown as e (e.id)}
				{@const api = e.type === 'api' ? apiLabel(e.name) : null}
				{@const missing = gaps.get(e.id)}
				<li>
					<a
						href={portalHref(team, e.id)}
						class="flex h-full flex-col rounded-lg border bg-card px-4 py-3 hover:border-gold/60"
						style="border-left: 3px solid {kindStyle(e.type).tone}"
					>
						<div class="flex items-start gap-2.5">
							<KindMark type={e.type} size="sm" />
							<div class="min-w-0 flex-1">
								<p class="truncate text-sm font-medium" title={e.title}>
									{#if api?.method}<span
											class="mr-1.5 rounded px-1 py-px font-mono text-[0.65rem] font-semibold"
											style="color: var(--working); background: color-mix(in srgb, var(--working) 12%, transparent)"
											>{api.method}</span
										>{api.label}{:else}{e.name}{/if}
								</p>
								<p class="text-[0.7rem] text-muted-foreground uppercase">{kindStyle(e.type).one}</p>
							</div>
						</div>
						{#if e.about}
							<p class="mt-2 line-clamp-2 text-xs text-muted-foreground">{e.about}</p>
						{/if}
						<div
							class="mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-3 text-[0.7rem] text-muted-foreground"
						>
							{#if e.owner}<span
									>Owner <b class="font-medium text-foreground">{splitTitle(e.owner.title).name}</b
									></span
								>{/if}
							{#if e.repo}<span class="font-mono">{splitTitle(e.repo.title).name}</span>{/if}
							{#if e.partOf}<span>part of {splitTitle(e.partOf.title).name}</span>{/if}
							{#if missing}<span class="rounded-full border border-dashed px-1.5"
									>{missing.length} not known</span
								>{/if}
						</div>
					</a>
				</li>
			{:else}
				<li class="text-sm text-muted-foreground">Nothing here matches.</li>
			{/each}
		</ul>
	{/if}
{/await}
