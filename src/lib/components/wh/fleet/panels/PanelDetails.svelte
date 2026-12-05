<script lang="ts">
	import { ChevronDown } from '@lucide/svelte';
	import type { Component, Snippet } from 'svelte';

	/** Technical detail folded away until the captain opens it. */
	let {
		summary,
		hint,
		icon: Icon,
		open = $bindable(false),
		id,
		testid,
		children
	}: {
		summary: string;
		hint?: string | null;
		icon?: Component<{ class?: string; 'aria-hidden'?: 'true' }>;
		open?: boolean;
		id?: string;
		testid?: string;
		children: Snippet;
	} = $props();
</script>

<details class="group mt-4 rounded-lg border bg-card" {id} bind:open data-testid={testid}>
	<summary
		class="flex cursor-pointer list-none items-center gap-3 px-4 py-3 font-medium select-none [&::-webkit-details-marker]:hidden"
	>
		{#if Icon}<Icon class="size-4 text-muted-foreground" aria-hidden="true" />{/if}
		<span>{summary}</span>
		{#if hint}<span class="text-sm font-normal text-muted-foreground">{hint}</span>{/if}
		<ChevronDown
			class="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180"
			aria-hidden="true"
		/>
	</summary>
	<div class="border-t border-hair px-4 py-4">{@render children()}</div>
</details>
