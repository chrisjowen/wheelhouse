<script lang="ts">
	import { ExternalLink, Info } from '@lucide/svelte';
	import { ago } from '$lib/format';
	import {
		portalHref,
		relWords,
		type PortalAnswer,
		type PortalOverview,
		type PortalResult
	} from '$lib/portal';
	import AskPortal from '$lib/components/wh/portal/AskPortal.svelte';
	import PortalAbout from '$lib/components/wh/portal/PortalAbout.svelte';
	import Receipt from '$lib/components/wh/portal/Receipt.svelte';
	import PanelCounts from './PanelCounts.svelte';
	import PanelDetails from './PanelDetails.svelte';
	import PanelHead from './PanelHead.svelte';
	import PanelPill from './PanelPill.svelte';

	/**
	 * A team's dev portal as panels (the `fleetPanels` flag): counts at a glance,
	 * what the captain owns and what crews filed lately as short lists, the question
	 * box, and each fact's receipt folded away.
	 */
	let {
		team,
		o,
		q,
		answer
	}: {
		team: string;
		o: PortalOverview;
		q: string;
		answer: PortalResult<PortalAnswer> | null;
	} = $props();
	const now = Date.now();
	const gaps = $derived(o.you.owns.reduce((n, it) => n + it.notKnown.length, 0));
	const SHOWN = 6;
</script>

<PanelHead
	kicker="Fleet · Knowledge · {o.team.name}"
	title="{o.team.name}’s"
	gold="dev portal"
	sub="What you own, and what crews filed lately as they worked."
>
	{#snippet aside()}
		{#if o.team.portal}<a
				class="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted/40"
				href={o.team.portal}
				target="_blank"
				rel="noreferrer"
				>Full dev portal on Fleetyard<ExternalLink class="size-3.5" aria-hidden="true" /></a
			>{/if}
	{/snippet}
</PanelHead>

<div class="mt-6 rounded-lg border bg-card">
	<PanelCounts
		testid="portal-counts"
		items={[
			{ n: o.you.owns.length, label: 'You own' },
			{ n: o.latest.length, label: 'Filed lately' },
			{ n: gaps, label: 'Not known yet', need: true }
		]}
	/>
</div>

<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-start">
	<div class="min-w-0">
		<div class="flex items-baseline justify-between gap-3">
			<h2 class="section-label flex-1">What you own</h2>
			{#if o.you.owns.length > SHOWN}<span class="text-xs text-muted-foreground"
					>{SHOWN} of {o.you.owns.length}</span
				>{/if}
		</div>
		{#if !o.you.person}
			<p
				class="mt-3 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground"
				data-testid="portal-owns"
			>
				The dev portal doesn’t know which person you are yet: no one has filed a person with your
				GitHub login.
			</p>
		{:else if o.you.owns.length}
			<ul class="mt-3 divide-y divide-hair rounded-lg border bg-card" data-testid="portal-owns">
				{#each o.you.owns.slice(0, SHOWN) as it (it.id)}
					<li>
						<a
							class="flex items-center gap-3 px-4 py-3 hover:bg-muted/30"
							href={portalHref(team, it.id)}
						>
							<span class="min-w-0 flex-1 truncate text-sm"
								><span class="font-medium">{it.title}</span>
								<span class="text-xs text-muted-foreground">· {it.type}</span></span
							>
							{#if it.notKnown.length}
								<PanelPill tone="need" text="{it.notKnown.length} not known" />
							{:else}
								<PanelPill tone="ok" text="Known" />
							{/if}
						</a>
					</li>
				{/each}
			</ul>
		{:else}
			<p
				class="mt-3 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground"
				data-testid="portal-owns"
			>
				Nothing filed as yours yet.
			</p>
		{/if}

		<div class="mt-6"><AskPortal {team} {q} {answer} /></div>
	</div>

	<div class="min-w-0">
		<h2 class="section-label">Learned lately</h2>
		{#if o.latest.length}
			<ol class="mt-3" data-testid="portal-latest">
				{#each o.latest.slice(0, SHOWN) as f, i (i)}
					<li class="relative grid grid-cols-[1rem_minmax(0,1fr)] gap-2 pb-4 text-sm">
						{#if i < Math.min(SHOWN, o.latest.length) - 1}<span
								class="absolute top-3.5 bottom-0 left-[0.27rem] w-px bg-hair"
								aria-hidden="true"
							></span>{/if}
						<span
							class="relative mt-1.5 size-2.5 rounded-full {i === 0 ? 'bg-success' : 'bg-hair'}"
							aria-hidden="true"
						></span>
						<span class="min-w-0">
							<a class="font-medium hover:underline" href={portalHref(team, f.id)}>{f.title}</a
							>{#if f.rel && f.target}{` ${relWords(f.rel)} `}<a
									class="hover:underline"
									href={portalHref(team, f.target)}>{f.targetTitle ?? f.target}</a
								>{/if}
							{#if f.evidence?.observedAt}<span class="block text-xs text-muted-foreground"
									>{ago(f.evidence.observedAt, now)}</span
								>{/if}
						</span>
					</li>
				{/each}
			</ol>
		{:else}
			<p class="mt-3 text-sm text-muted-foreground" data-testid="portal-latest">
				Nothing filed yet.
			</p>
		{/if}

		{#if o.latest.some((f) => f.evidence)}
			<PanelDetails summary="Receipts" hint="where each was seen" testid="portal-receipts">
				<ul class="grid gap-3 text-sm">
					{#each o.latest.slice(0, SHOWN) as f, i (i)}
						{#if f.evidence}
							<li>
								<span class="font-medium">{f.title}</span>
								<div class="mt-0.5"><Receipt evidence={f.evidence} {now} /></div>
							</li>
						{/if}
					{/each}
				</ul>
			</PanelDetails>
		{/if}
		<PanelDetails summary="About this portal" icon={Info} testid="portal-about">
			<PortalAbout what="each one" />
			<p class="mt-3 text-xs text-muted-foreground">
				Read {o.readAt ? ago(o.readAt, now) : 'just now'} · you read it as {o.team.access}.
			</p>
		</PanelDetails>
	</div>
</div>
