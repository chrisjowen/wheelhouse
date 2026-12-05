<script lang="ts">
	import { mateNames } from '$lib/client/matenames.svelte';

	/** A second mate's initial in a round mark, then its id and, muted after it, its alias. */
	let { id, size = 'md' }: { id: string; size?: 'sm' | 'md' } = $props();
	const alias = $derived(mateNames.names[id] ?? null);
</script>

<span
	class="grid shrink-0 place-items-center rounded-full bg-teal/15 font-semibold text-teal uppercase {size ===
	'sm'
		? 'size-8 text-xs'
		: 'size-10 text-sm'}"
	aria-hidden="true">{id.slice(0, 1)}</span
>
<span class="min-w-0 truncate">
	<span class="font-semibold">{id}</span>{#if alias}<span class="text-muted-foreground"
			>{` · ${alias}`}</span
		>{/if}
</span>
