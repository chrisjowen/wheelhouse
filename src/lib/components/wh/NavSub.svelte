<script lang="ts">
	import { Lock } from '@lucide/svelte';
	import type { SubSection } from '$lib/nav';

	/**
	 * A section's own pages, listed under it in the menu (Fleet's). One that cannot open yet
	 * stays in the list, locked, and leads to where to go first, saying why.
	 */
	let { pages, label }: { pages: SubSection[]; label: string } = $props();
</script>

<ul class="nav-sub" aria-label={label}>
	{#each pages as p (p.href)}
		<li>
			{#if p.locked}
				<a
					href="/fleet"
					class="nav-subitem opacity-60"
					aria-disabled="true"
					title={p.locked}
					data-locked="true"
					><span class="flex-1 truncate">{p.label}</span><Lock
						class="size-3.5 shrink-0"
						aria-label="Locked"
					/></a
				>
			{:else}
				<a href={p.href} class="nav-subitem" aria-current={p.on ? 'page' : undefined}
					><span class="flex-1 truncate">{p.label}</span></a
				>
			{/if}
		</li>
	{/each}
</ul>
