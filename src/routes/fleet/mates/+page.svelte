<script lang="ts">
	import { currentFleet, live } from '$lib/client/live.svelte';
	import SecondMateCard from '$lib/components/wh/mates/SecondMateCard.svelte';
	import ComingSoon from '$lib/components/wh/fleet/ComingSoon.svelte';
	import StopMate from '$lib/components/wh/fleet/StopMate.svelte';
	import { page } from '$app/state';
	import MatePanelCard from '$lib/components/wh/fleet/panels/MatePanelCard.svelte';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import { fleetPanelsOn } from '$lib/fleetpanels';

	/**
	 * Fleet → Second mates: second mates on demand. A new one on a cloud machine of its own is
	 * Firstmates & machines → New cloud machine; one on the captain's own hosts is coming soon
	 * (lib/fleet.ts FLEET_COMING_SOON). Those already running in the cloud stay here, each with
	 * Stop. Every second mate, here or on the captain's own hosts, stays on the Second mates
	 * page and in the menu.
	 */
	const snapshot = $derived(currentFleet());
	const all = $derived(snapshot?.secondMates ?? []);
	const cloud = $derived(all.filter((m) => m.link));
	const others = $derived(all.length - cloud.length);
	const panels = $derived(fleetPanelsOn(page.data));
</script>

<svelte:head><title>Second mates · Fleet · Wheelhouse</title></svelte:head>

{#if panels}
	<PanelHead
		kicker="Fleet · Second mates"
		title="Second mates on"
		gold="demand"
		sub="A Firstmate on a cloud machine of its own: it runs its own crew, keeps working while this computer sleeps, and its questions come to Decisions."
	/>
{:else}
	<p class="mono-label">Fleet · Second mates</p>
	<h1 class="mt-2 text-2xl">Second mates on <em class="text-gold">demand</em></h1>
	<p class="mt-2 max-w-prose text-sm text-muted-foreground">
		A Firstmate on a cloud machine of its own. It runs its own crew, keeps working while this
		computer sleeps, and joins the second mates in the menu; its questions come to Decisions.
	</p>
{/if}
<span id="launch"></span>
<a
	class="mt-6 flex items-start gap-3 rounded-lg border border-dashed bg-card px-4 py-4 hover:bg-muted/40"
	href="/fleet/machines/new"
	data-testid="fleet-mates-new"
>
	<span class="min-w-0 flex-1">
		<span class="block font-medium">New cloud machine</span>
		<span class="block text-sm text-muted-foreground"
			>A second mate on a machine of its own, for the fleet you are looking at. Ephemeral unless you
			say otherwise.</span
		>
	</span>
	<span class="text-sm text-muted-foreground">→</span>
</a>
<ComingSoon title="Second mates on your own hosts" testid="fleet-mates-coming-soon">
	Second mates on one of your own hosts over SSH arrive in a coming release.
</ComingSoon>

{#if cloud.length}
	<section class="mt-8" aria-labelledby="fleet-mates-cloud" data-testid="fleet-mates-cloud">
		<h2 id="fleet-mates-cloud" class="section-label">
			In the cloud <span class="tabular">{cloud.length}</span>
		</h2>
		{#if snapshot?.stale && snapshot.staleReason}
			<p class="mt-2 text-sm text-warning">{snapshot.staleReason}</p>
		{/if}
		{#if panels}
			<div
				class="mt-4 grid gap-5 sm:grid-cols-[repeat(auto-fill,minmax(19rem,1fr))]"
				data-testid="panel-mates"
			>
				{#each cloud as m (m.id)}
					<MatePanelCard mate={m}>
						{#snippet actions()}<StopMate mate={m} />{/snippet}
					</MatePanelCard>
				{/each}
			</div>
		{:else}
			<div class="mt-4 flex flex-col gap-6">
				{#each cloud as m (m.id)}
					<SecondMateCard mate={m} now={live.now}>
						{#snippet actions()}<StopMate mate={m} />{/snippet}
					</SecondMateCard>
				{/each}
			</div>
		{/if}
	</section>
{/if}

{#if others}
	<p class="mt-4 text-sm text-muted-foreground" data-testid="fleet-mates-others">
		{others}
		{others === 1 ? 'more runs' : 'more run'} on this computer or your own hosts:
		<a class="underline" href="/second-mates">every second mate</a>.
	</p>
{/if}
