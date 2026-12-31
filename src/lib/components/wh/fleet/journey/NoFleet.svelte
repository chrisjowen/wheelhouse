<script lang="ts">
	import { Anchor } from '@lucide/svelte';
	import { FLEET_FIRST_VERSION } from '$lib/fleet';
	import type { FleetsView } from '$lib/fleets';
	import NotConnected from './NotConnected.svelte';

	/**
	 * A fleet's own page with no fleet selected: connect first, select one in the header's fleet
	 * switcher (the one place a fleet is picked, for every page), or make or join one.
	 */
	let { fleets, title }: { fleets: FleetsView; title: string } = $props();

	const createJoin = FLEET_FIRST_VERSION ? '/fleet?tab=gateway' : '/fleet/start';
</script>

{#if fleets.list}
	<p class="mono-label">Fleet · {title}</p>
	<h1 class="mt-2 text-2xl">{title}</h1>
	<p
		class="mt-4 flex max-w-prose items-start gap-2.5 rounded-md border bg-muted/40 px-3.5 py-3 text-sm"
		data-testid="fleet-no-fleet"
	>
		<Anchor class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
		<span>
			{#if fleets.list.fleets.length}
				No fleet selected. Pick one in the header’s <b class="font-medium">Fleet</b> switcher, or
				<a class="font-medium underline" href={createJoin}>create or join one</a>, to see its
				{title.toLowerCase()} here.
			{:else}
				You’re in no fleet yet. <a class="font-medium underline" href={createJoin}
					>Create one, or join one</a
				>, to see its {title.toLowerCase()} here.
			{/if}
		</span>
	</p>
{:else}
	<NotConnected {fleets} {title} />
{/if}
