<script lang="ts">
	import { ArrowLeft } from '@lucide/svelte';
	import {
		accessRemoved,
		launchWho,
		type FleetCloud,
		type FleetsResult,
		type FleetsView
	} from '$lib/fleets';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import AccessRemoved from '$lib/components/wh/fleet/journey/AccessRemoved.svelte';
	import NoFleet from '$lib/components/wh/fleet/journey/NoFleet.svelte';
	import AddSecondMateWizard from '$lib/components/wh/mates/AddSecondMateWizard.svelte';

	/**
	 * Fleet → Firstmates & machines → New cloud machine: a second mate on a Fleetyard machine
	 * of its own, launched for the fleet the captain is looking at as its cloud policy allows,
	 * ephemeral by its default unless they say otherwise, and approved with their passkey on
	 * Fleetyard. Firstmate can ask for one, but never starts one itself.
	 */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
	const fleet = $derived(fleets.current);
	const result = $derived(data.cloud as FleetsResult<FleetCloud> | null);
	const cloud = $derived(result?.ok ? result.value : null);
</script>

<svelte:head><title>New cloud machine · Fleet · Wheelhouse</title></svelte:head>

{#if !fleet || !fleets.list}
	<NoFleet {fleets} title="New cloud machine" />
{:else}
	<a
		class="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
		href="/fleet/machines"><ArrowLeft class="size-4" aria-hidden="true" />Firstmates & machines</a
	>
	<div class="mt-3">
		<PanelHead
			kicker="Fleet · {fleet.name}"
			title="New cloud"
			gold="machine"
			sub="A second mate on a machine of its own: it runs its own crew and keeps working while this computer sleeps."
			testid="fleet-cloud-new-title"
		/>
	</div>
	{#if accessRemoved(fleet)}<AccessRemoved {fleet} shipId={fleets.list.ship.id} />{/if}

	{#if result && !result.ok}
		<p class="mt-6 text-sm text-danger" role="alert">{result.message}</p>
	{:else if cloud && !cloud.canLaunch}
		<section class="surface mt-6 p-5 sm:p-6" data-testid="fleet-cloud-cannot">
			<p class="font-medium">You can’t launch one for {fleet.name} now.</p>
			<p class="mt-1 text-sm text-muted-foreground">{cloud.why}</p>
			{#if cloud.policy.on}<p class="mt-1 text-sm text-muted-foreground">
					{launchWho(cloud.policy.who)} may launch them.
				</p>{/if}
			{#if cloud.manage}<a
					class="mt-3 inline-block text-sm underline"
					href={cloud.manage}
					target="_blank"
					rel="noreferrer noopener">Cloud policy on Fleetyard ↗</a
				>{/if}
		</section>
	{:else if cloud}
		<div class="mt-6">
			<AddSecondMateWizard
				embedded
				forFleet={{
					slug: fleet.slug,
					name: fleet.name,
					ephemeralDefault: cloud.policy.ephemeralDefault
				}}
			/>
		</div>
	{/if}
{/if}
