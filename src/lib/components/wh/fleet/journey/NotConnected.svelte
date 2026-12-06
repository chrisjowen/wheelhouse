<script lang="ts">
	import { Laptop } from '@lucide/svelte';
	import type { FleetsView } from '$lib/fleets';

	/**
	 * A Fleet page that works through this Mac's pairing, when there is none to work through
	 * (connect first), or Fleetyard's fleets could not be read (with why).
	 */
	let { fleets, title }: { fleets: FleetsView; title: string } = $props();
</script>

<p class="mono-label">Fleet · {title}</p>
<h1 class="mt-2 text-2xl">{title}</h1>
<p
	class="mt-4 flex max-w-prose items-start gap-2.5 rounded-md border bg-muted/40 px-3.5 py-3 text-sm"
	data-testid="fleet-not-connected"
>
	<Laptop class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
	<span>
		{#if !fleets.paired}
			Connect this Mac first, in <a class="font-medium underline" href="/fleet">Fleet → Overview</a
			>: Wheelhouse acts on Fleetyard for you through it.
		{:else if fleets.error}
			Fleetyard’s fleets could not be read: {fleets.error}
		{:else}
			This gateway has no fleets to make or join. <a class="font-medium underline" href="/fleet"
				>Fleet → Overview</a
			> shows what it says about this ship.
		{/if}
	</span>
</p>
