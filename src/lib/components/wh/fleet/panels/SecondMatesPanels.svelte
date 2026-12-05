<script lang="ts">
	import { Monitor } from '@lucide/svelte';
	import { page } from '$app/state';
	import { inbox } from '$lib/client/inbox.svelte';
	import { currentFleet, live } from '$lib/client/live.svelte';
	import { mateName } from '$lib/client/matenames.svelte';
	import { pressingDecision } from '$lib/fleetpanels';
	import type { InboxView } from '$lib/inbox';
	import MateHostDetails from './MateHostDetails.svelte';
	import MatePanelCard from './MatePanelCard.svelte';
	import NeedsYou from './NeedsYou.svelte';
	import PanelDetails from './PanelDetails.svelte';
	import PanelHead from './PanelHead.svelte';

	/**
	 * Second mates as panels (the `fleetPanels` flag): the one question any of them
	 * waits on you for, then each as a card with its work at a glance, opening its
	 * own page; where each runs is folded away.
	 */
	const fleet = $derived(currentFleet());
	const mates = $derived(fleet?.secondMates ?? []);
	const omitted = $derived(fleet?.secondMatesOmitted ?? 0);
	const decision = $derived(
		pressingDecision(inbox.shown(live.now, page.data.inbox as InboxView | null).shown, live.now)
	);
</script>

<PanelHead
	kicker="Fleet · Second mates"
	title="Your"
	gold="second mates"
	sub="Each runs its own crew, on this computer or another host. Their questions are in Decisions."
>
	{#snippet aside()}
		<span
			class="inline-flex items-center gap-2 rounded-md border border-hair px-3 py-1.5 text-sm text-muted-foreground"
			title="Launching second mates is coming soon"
			>+ Add second mate · <span class="text-xs uppercase">Soon</span></span
		>
	{/snippet}
</PanelHead>

{#if fleet?.stale && fleet.staleReason}
	<p class="mt-3 text-sm text-warning">{fleet.staleReason}</p>
{/if}

{#if decision}
	<div class="mt-6"><NeedsYou card={decision} /></div>
{/if}

{#if mates.length}
	<div
		class="mt-6 grid gap-5 sm:grid-cols-[repeat(auto-fill,minmax(19rem,1fr))]"
		data-testid="panel-mates"
	>
		{#each mates as m (m.id)}
			<MatePanelCard mate={m} />
		{/each}
	</div>
	{#if omitted}
		<p class="mt-4 text-sm text-muted-foreground">
			Firstmate’s snapshot leaves out {omitted} more {omitted === 1
				? 'second mate'
				: 'second mates'}.
		</p>
	{/if}
	<PanelDetails
		summary="Connection and host details"
		hint={`${mates.length} ${mates.length === 1 ? 'host' : 'hosts'}`}
		icon={Monitor}
		testid="panel-mates-hosts"
	>
		<div class="grid gap-5">
			{#each mates as m (m.id)}
				<section>
					<h3 class="font-medium">{mateName(m.id)}</h3>
					<div class="mt-1.5"><MateHostDetails mate={m} /></div>
				</section>
			{/each}
		</div>
	</PanelDetails>
{:else if fleet?.collectedAt}
	<p class="mt-6 rounded-lg border bg-card p-5 text-muted-foreground">
		Firstmate runs no second mates.
	</p>
{:else}
	<p class="mt-6 rounded-lg border bg-card p-5 text-muted-foreground" aria-busy="true">
		Reading Firstmate…
	</p>
{/if}
