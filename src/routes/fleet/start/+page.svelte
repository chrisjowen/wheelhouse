<script lang="ts">
	import type { FleetsView } from '$lib/fleets';
	import FleetChoose from '$lib/components/wh/fleet/journey/FleetChoose.svelte';
	import NotConnected from '$lib/components/wh/fleet/journey/NotConnected.svelte';

	/** Fleet → Create or join: step 2, for a first fleet or another one. */
	let { data } = $props();
	const fleets = $derived(data.fleets as FleetsView);
</script>

<svelte:head><title>Create or join · Fleet · Wheelhouse</title></svelte:head>

{#if fleets.list}
	<FleetChoose list={fleets.list} first={!fleets.list.fleets.length} />
{:else}
	<NotConnected {fleets} title="Create or join" />
{/if}
