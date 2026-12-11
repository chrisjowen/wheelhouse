<script lang="ts">
	/**
	 * The header's Fleet chip in Fleet's first version, mirroring the Fleet overview it opens:
	 * Fleet · not connected (a grey dot), or a green light and the fleets the captain is in,
	 * none yet before there is one. `names` is null while connected but the fleets have not
	 * been read yet (a slow Gateway), when it says only that it is connected.
	 */
	let { connected, names }: { connected: boolean; names: string[] | null } = $props();

	const label = $derived(
		!connected
			? 'not connected'
			: names === null
				? 'connected'
				: names.length
					? names.join(', ')
					: 'none yet'
	);
</script>

<a
	href="/fleet"
	class="hidden h-8 max-w-72 shrink-0 items-center gap-2 rounded-full border border-border bg-card/60 px-3 py-1 text-sm text-muted-foreground hover:bg-muted/60 md:flex"
	aria-label="Fleet: {connected
		? 'connected to the Gateway'
		: 'not connected'}, {label}. Open the Fleet overview."
	data-testid="team-chip"
	data-connected={connected}
>
	<span
		class="size-2 shrink-0 rounded-full {connected ? 'bg-success' : 'bg-muted-foreground'}"
		aria-hidden="true"
	></span>
	<span class="truncate">Fleet · <span class="text-foreground">{label}</span></span>
</a>
