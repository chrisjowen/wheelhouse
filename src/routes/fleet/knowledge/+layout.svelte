<script lang="ts">
	import type { FleetFeatureView, FleetView } from '$lib/fleet';
	import SwitchedOff from '$lib/components/wh/fleet/SwitchedOff.svelte';
	import { page } from '$app/state';

	/** Fleet → Knowledge, or why the fleet switched it off. */
	let { data, children } = $props();
	const off = $derived(data.knowledgeOff as FleetFeatureView | null);
	const filingOff = $derived(data.filingOff as FleetFeatureView | null);
	const fleet = $derived((data.membership as FleetView | null)?.fleet?.name ?? null);
	// The Knowledge home and its setup say where filing stands themselves.
	const ownWords = $derived(/^\/fleet\/knowledge(\/setup)?\/?$/.test(page.url.pathname));
</script>

{#if off}
	<p class="mono-label mt-6">Fleet · Knowledge</p>
	<h1 class="mt-2 text-2xl">Your team’s dev portal</h1>
	<SwitchedOff feature={off} {fleet} />
{:else}
	{@render children()}
	{#if filingOff && !ownWords}
		<p class="mt-6 max-w-prose text-xs text-muted-foreground" data-testid="knowledge-filing-off">
			Your crew reads the dev portal but doesn’t file into it: {filingOff.note ?? 'switched off.'}
		</p>
	{/if}
{/if}
