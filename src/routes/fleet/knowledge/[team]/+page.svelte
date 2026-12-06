<script lang="ts">
	import { ArrowRight, Send, Sparkles } from '@lucide/svelte';
	import { ago } from '$lib/format';
	import {
		busiest,
		crewName,
		filedLately,
		kindStyle,
		knowledgeMap,
		owners,
		shortName,
		suggestedQuestions,
		unowned,
		type KnowledgeGraph
	} from '$lib/knowledge-portal';
	import { portalHref, relWords, type PortalOverview, type PortalResult } from '$lib/portal';
	import AskBar from '$lib/components/wh/knowledge-portal/AskBar.svelte';
	import KindMark from '$lib/components/wh/knowledge-portal/KindMark.svelte';
	import SystemMap from '$lib/components/wh/knowledge-portal/SystemMap.svelte';

	/**
	 * A team's knowledge at a glance, as pictures more than words: ask it something; how much it
	 * knows of each kind; how its busiest systems connect; who owns what; what crews filed lately;
	 * and what is not known yet, each with a way to send a crew to find out.
	 */
	let { data } = $props();
	const team = $derived(data.team as string);
	const result = $derived(data.overview as PortalResult<PortalOverview> | null);
	const o = $derived(result?.ok ? result.value : null);
	const graph = $derived(data.graph as Promise<KnowledgeGraph | null>);
	const base = $derived(`/fleet/knowledge/${encodeURIComponent(team)}`);
	const now = Date.now();
	const firstName = shortName;

	/** The words Firstmate is given to send a crew after what is not known yet. */
	const crewFor = (title: string, gaps: string[]) =>
		`/?draft=${encodeURIComponent(
			`Send a crew to find out, for ${o?.team.name ?? team}’s knowledge, about ${firstName(title)}: ${gaps.join('; ')}. File what it finds with its evidence.`
		)}`;
</script>

<svelte:head><title>{o ? o.team.name : 'Knowledge'} · Knowledge · Wheelhouse</title></svelte:head>

{#if o}
	<section class="mt-6" aria-label="Ask">
		{#await graph}
			<AskBar {team} big suggestions={suggestedQuestions(null)} />
		{:then g}
			<AskBar {team} big suggestions={suggestedQuestions(g)} />
		{/await}
	</section>

	<section class="mt-7" aria-labelledby="kn-kinds">
		<h2 id="kn-kinds" class="sr-only">What the team knows, by kind</h2>
		<ul
			class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
			data-testid="knowledge-kinds"
		>
			{#each o.counts as c (c.type)}
				<li>
					<a
						href="{base}/catalog?kind={encodeURIComponent(c.type)}"
						class="group flex items-center gap-3 rounded-lg border bg-card px-3 py-2.5 hover:border-gold/60"
					>
						<KindMark type={c.type} />
						<span class="min-w-0">
							<span class="block font-title text-[1.6rem] leading-none">{c.n}</span>
							<span class="block truncate text-xs text-muted-foreground group-hover:text-foreground"
								>{c.n === 1 ? kindStyle(c.type).one : kindStyle(c.type).many}</span
							>
						</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>

	<div
		class="mt-7 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]"
	>
		<section class="min-w-0 rounded-lg border bg-card" aria-labelledby="kn-map">
			<div class="flex items-baseline justify-between gap-3 border-b border-hair px-4 py-3">
				<h2 id="kn-map" class="mono-label">How it connects</h2>
				<a
					class="inline-flex items-center gap-1 text-sm text-gold hover:underline"
					href="{base}/map">Open the map<ArrowRight class="size-3.5" aria-hidden="true" /></a
				>
			</div>
			<div class="p-3">
				{#await graph}
					<div class="h-56 animate-pulse rounded-md bg-muted/60" aria-label="Drawing the map"></div>
				{:then g}
					{#if g}
						{@const m = knowledgeMap(busiest(g))}
						{#if m.nodes.length}
							<SystemMap map={m} {team} compact />
							<p class="mt-2 px-1 text-xs text-muted-foreground">
								The busiest systems of the busiest repositories, by what they call and use.
							</p>
						{:else}
							<p class="px-1 py-6 text-sm text-muted-foreground">
								No calls between systems filed yet.
							</p>
						{/if}
					{:else}
						<p class="px-1 py-6 text-sm text-muted-foreground">
							The map needs this ship’s knowledge access to the team (members only).
						</p>
					{/if}
				{/await}
			</div>
		</section>

		<section
			class="min-w-0 rounded-lg border bg-card"
			aria-labelledby="kn-owners"
			data-testid="knowledge-owners"
		>
			<h2 id="kn-owners" class="mono-label border-b border-hair px-4 py-3">Who owns what</h2>
			<div class="px-4 py-4">
				{#await graph}
					<div class="h-24 animate-pulse rounded-md bg-muted/60"></div>
				{:then g}
					{#if g}
						{@const os = owners(g).slice(0, 5)}
						{@const none = unowned(g)}
						{@const most = Math.max(1, ...os.map((x) => x.n), none)}
						<ul class="grid gap-3">
							{#each os as x (x.owner.id)}
								<li>
									<div class="flex items-baseline justify-between gap-3 text-sm">
										<a class="truncate hover:underline" href={portalHref(team, x.owner.id)}
											>{firstName(x.owner.title)}</a
										>
										<span class="shrink-0 font-mono text-xs text-muted-foreground">{x.n}</span>
									</div>
									<div class="mt-1 h-1.5 rounded-full bg-muted">
										<div
											class="h-full rounded-full bg-gold"
											style="width: {(x.n / most) * 100}%"
										></div>
									</div>
								</li>
							{/each}
							{#if none}
								<li>
									<div class="flex items-baseline justify-between gap-3 text-sm">
										<span class="text-muted-foreground">No owner filed</span>
										<span class="shrink-0 font-mono text-xs text-muted-foreground">{none}</span>
									</div>
									<div class="mt-1 h-1.5 rounded-full bg-muted">
										<div
											class="h-full rounded-full bg-muted-foreground/40"
											style="width: {(none / most) * 100}%"
										></div>
									</div>
								</li>
							{/if}
						</ul>
					{:else}
						<p class="text-sm text-muted-foreground">
							Ownership shows with the team’s knowledge access.
						</p>
					{/if}
				{/await}
				{#if o.you.owns.length}
					<p class="mono-label mt-5">Yours</p>
					<ul class="mt-2 flex flex-wrap gap-1.5" data-testid="knowledge-yours">
						{#each o.you.owns.slice(0, 8) as it (it.id)}
							<li>
								<a
									class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs hover:border-gold/60"
									href={portalHref(team, it.id)}
									><span class="size-1.5 rounded-full" style="background: {kindStyle(it.type).tone}"
									></span>{firstName(it.title)}</a
								>
							</li>
						{/each}
						{#if o.you.owns.length > 8}<li class="self-center text-xs text-muted-foreground">
								+{o.you.owns.length - 8} more
							</li>{/if}
					</ul>
				{/if}
			</div>
		</section>
	</div>

	<div class="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
		<section
			class="min-w-0 rounded-lg border bg-card"
			aria-labelledby="kn-latest"
			data-testid="portal-latest"
		>
			<div class="flex items-baseline justify-between gap-3 border-b border-hair px-4 py-3">
				<h2 id="kn-latest" class="mono-label">Filed lately</h2>
				{#if o.latest[0]?.evidence?.observedAt}<span class="text-xs text-muted-foreground"
						>last {ago(o.latest[0].evidence.observedAt, now)}</span
					>{/if}
			</div>
			{#if o.latest.length}
				<ol class="divide-y divide-hair">
					{#each filedLately(o.latest).slice(0, 7) as f, i (i)}
						<li class="flex gap-3 px-4 py-2.5">
							<KindMark type={f.type} size="sm" />
							<div class="min-w-0 flex-1 text-sm">
								<p class="truncate">
									<a class="font-medium hover:underline" href={portalHref(team, f.id)}
										>{shortName(f.title)}</a
									>{#if f.rel && f.target}<span class="text-muted-foreground"
											>{` ${relWords(f.rel)} `}</span
										><a class="hover:underline" href={portalHref(team, f.target)}
											>{shortName(f.targetTitle ?? f.target)}</a
										>{/if}
								</p>
								{#if f.evidence}
									<p class="mt-0.5 truncate text-xs text-muted-foreground">
										{crewName(f.evidence.filedBy)}{#if f.evidence.observedAt}
											· {ago(f.evidence.observedAt, now)}{/if}{#if f.more}
											· {f.more + 1} facts{/if}
									</p>
								{/if}
							</div>
						</li>
					{/each}
				</ol>
			{:else}
				<p class="px-4 py-4 text-sm text-muted-foreground">Nothing filed yet.</p>
			{/if}
		</section>

		<section
			class="min-w-0 rounded-lg border border-dashed bg-card"
			aria-labelledby="kn-gaps"
			data-testid="knowledge-gaps"
		>
			<div class="flex items-baseline justify-between gap-3 border-b border-hair px-4 py-3">
				<h2 id="kn-gaps" class="mono-label">Not known yet</h2>
				<span class="text-xs text-muted-foreground">{o.notKnown.length} with gaps</span>
			</div>
			{#if o.notKnown.length}
				<ul class="divide-y divide-hair">
					{#each o.notKnown.slice(0, 6) as g (g.id)}
						<li class="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
							<KindMark type={g.type} size="sm" />
							<div class="min-w-0 flex-1">
								<a class="text-sm font-medium hover:underline" href={portalHref(team, g.id)}
									>{firstName(g.title)}</a
								>
								<div class="mt-1 flex flex-wrap gap-1">
									{#each g.notKnown as gap (gap)}
										<span
											class="rounded-full border border-dashed px-2 py-px text-[0.7rem] text-muted-foreground"
											>{gap}</span
										>
									{/each}
								</div>
							</div>
							<a
								class="inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:border-gold/60 hover:text-gold"
								href={crewFor(g.title, g.notKnown)}
								><Send class="size-3" aria-hidden="true" />Send a crew</a
							>
						</li>
					{/each}
				</ul>
				{#if o.notKnown.length > 6}
					<p class="border-t border-hair px-4 py-2 text-xs text-muted-foreground">
						{o.notKnown.length - 6} more in the catalogue.
					</p>
				{/if}
			{:else}
				<p class="flex items-center gap-2 px-4 py-4 text-sm text-muted-foreground">
					<Sparkles class="size-4 text-success" aria-hidden="true" />Nothing important missing.
				</p>
			{/if}
		</section>
	</div>
{/if}
