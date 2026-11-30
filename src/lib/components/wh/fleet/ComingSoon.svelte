<script lang="ts">
	import { Hourglass } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	/**
	 * A Fleet page, or part of one, that is not offered yet: a calm card in its place saying
	 * what is coming, never a button that leads nowhere (lib/fleet.ts FLEET_COMING_SOON).
	 */
	let {
		title,
		testid = 'fleet-coming-soon',
		children
	}: { title: string; testid?: string; children?: Snippet } = $props();
</script>

<section
	class="mt-6 max-w-2xl rounded-lg border border-dashed bg-card px-5 py-4"
	aria-label="{title}: coming soon"
	data-testid={testid}
>
	<p class="mono-label flex items-center gap-2">
		<Hourglass class="size-3.5" aria-hidden="true" />Coming soon
	</p>
	<h2 class="mt-2 font-display text-lg font-semibold">{title}</h2>
	{#if children}<div class="mt-1 max-w-prose text-sm text-muted-foreground">
			{@render children()}
		</div>{/if}
</section>
