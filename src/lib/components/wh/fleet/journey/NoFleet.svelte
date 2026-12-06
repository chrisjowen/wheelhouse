<script lang="ts">
	import type { FleetsView } from '$lib/fleets';
	import NotConnected from './NotConnected.svelte';

	/** A fleet's own page with no fleet to show: connect first, or make or join one. */
	let { fleets, title }: { fleets: FleetsView; title: string } = $props();
</script>

{#if fleets.list}
	<p class="mono-label">Fleet · {title}</p>
	<h1 class="mt-2 text-2xl">{title}</h1>
	<p
		class="mt-4 max-w-prose rounded-md border bg-muted/40 px-3.5 py-3 text-sm"
		data-testid="fleet-no-fleet"
	>
		You’re in no fleet yet. <a class="font-medium underline" href="/fleet/start"
			>Create one, or join one</a
		>, and its {title.toLowerCase()} show here.
	</p>
{:else}
	<NotConnected {fleets} {title} />
{/if}
