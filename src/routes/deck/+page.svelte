<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { currentFleet, live } from '$lib/client/live.svelte';
	import { slots } from '$lib/client/slots.svelte';
	import { slotKey } from '$lib/plugins/keys';
	import { railInsights } from '$lib/client/insights.svelte';
	import RailColumn, { savedColumn, type Column } from '$lib/components/sea/RailColumn.svelte';

	/**
	 * On deck on its own page: "Needs you" in a phone's menu. On a wider screen the
	 * same rail docks beside the chat on the home page (or opens there as a sheet).
	 * "Chat about this" goes to the chat, where the composer picks up the task.
	 * With At sea on, it toggles to the fleet at sea as the rail does; a ship
	 * opens its task's stream in the chat (`/?ship=<task id>`).
	 */
	let { data } = $props();

	const fleet = $derived(currentFleet());
	const scope = $derived(page.url.searchParams.get('project'));
	const tasks = $derived((fleet?.tasks ?? []).filter((t) => !scope || t.projectId === scope));
	const cards = $derived(
		slots.entries(slotKey.fleet, data.slots, data.slotsAt).filter((e) => e.slot === 'home.card')
	);
	$effect(() => railInsights.seed(data.insights));
	const insights = $derived(railInsights.value ?? data.insights);
	$effect(() => {
		void live.revision;
		slots.refresh(slotKey.fleet, data.slotsAt);
	});

	const atSea = $derived(!!(page.data.features as { atSea?: boolean } | undefined)?.atSea);
	let column = $state<Column>('deck');
	const toChat = () => void goto(scope ? `/?project=${encodeURIComponent(scope)}` : '/');

	onMount(() => {
		column = savedColumn();
		return railInsights.connect();
	});
</script>

<svelte:head><title>On deck · Wheelhouse</title></svelte:head>

<main class="flex min-h-0 flex-1 flex-col bg-panel">
	<RailColumn
		{atSea}
		bind:column
		onPickShip={(id) =>
			id === 'firstmate' ? toChat() : void goto(`/?ship=${encodeURIComponent(id)}`)}
		tall
		{tasks}
		projects={fleet?.projects ?? []}
		secondMates={fleet?.secondMates ?? []}
		now={live.now}
		{insights}
		{scope}
		{cards}
		onChat={toChat}
	/>
</main>
