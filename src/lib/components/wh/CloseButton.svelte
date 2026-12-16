<script lang="ts">
	/**
	 * The one way to cross something off: a quiet ×, the same on a preview box, a task's
	 * panel and a notification card. Its label says what it closes; a phone gets a
	 * finger-sized target.
	 */
	import { X } from '@lucide/svelte';

	let {
		label,
		title = label,
		onclose,
		class: extra = '',
		...rest
	}: {
		/** What it closes, for a screen reader: "Close the preview". */
		label: string;
		title?: string;
		onclose: () => void;
		class?: string;
		[key: `data-${string}`]: unknown;
	} = $props();
</script>

<button
	type="button"
	class="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:size-10 {extra}"
	aria-label={label}
	{title}
	onclick={(e) => {
		e.stopPropagation();
		onclose();
	}}
	{...rest}><X class="size-4" aria-hidden="true" /></button
>
