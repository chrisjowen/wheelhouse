<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { lookAtFleet } from '$lib/client/fleets';
	import type { FleetEntry } from '$lib/fleets';

	/**
	 * The captain's fleets as a row of chips, for switching on a narrow screen where the
	 * header's fleet chip is hidden: the one shown is ticked, one this Mac is out of says so.
	 */
	let { fleets, current }: { fleets: FleetEntry[]; current: FleetEntry | null } = $props();

	let busy = $state<string | null>(null);

	async function show(slug: string) {
		if (slug === current?.slug) return;
		busy = slug;
		await lookAtFleet(slug);
		busy = null;
	}
</script>

{#if fleets.length > 1}
	<nav
		class="mt-4 flex flex-wrap items-center gap-2"
		aria-label="Your fleets"
		data-testid="fleet-switch"
	>
		<span class="mono-label">Your fleets</span>
		{#each fleets as f (f.slug)}
			<button
				type="button"
				class={[
					'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm',
					f.slug === current?.slug
						? 'border-gold/60 bg-gold/10 text-foreground'
						: 'border-hair bg-card text-muted-foreground hover:bg-muted/60'
				]}
				aria-current={f.slug === current?.slug ? 'true' : undefined}
				disabled={!!busy}
				onclick={() => show(f.slug)}
			>
				{#if f.slug === current?.slug}<Check class="size-3.5 text-gold" aria-hidden="true" />{/if}
				{f.kind === 'personal' ? 'Just me' : f.name}
				{#if f.kind === 'company' && !f.thisShip}<span class="text-xs text-warning"
						>· not this Mac</span
					>{/if}
			</button>
		{/each}
		<a class="text-sm text-muted-foreground underline" href="/fleet/start">Create or join</a>
	</nav>
{/if}
