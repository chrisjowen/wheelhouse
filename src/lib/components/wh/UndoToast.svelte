<script lang="ts">
	/**
	 * What was just closed or dismissed, with Undo, for a few seconds at the foot of the
	 * page (lib/client/dismiss.svelte.ts). Above the composer on a phone.
	 */
	import { Undo2, X } from '@lucide/svelte';
	import { undo } from '$lib/client/dismiss.svelte';
</script>

{#if undo.current}
	{@const t = undo.current}
	{#key t.id}
		<div
			class="fixed bottom-24 left-1/2 z-[60] flex w-[min(92vw,30rem)] -translate-x-1/2 items-center gap-3 rounded-lg border bg-background px-4 py-2.5 text-sm shadow-xl"
			role="status"
			data-undo-toast
		>
			<span class="min-w-0 flex-1 truncate">{t.text}</span>
			<button
				type="button"
				class="flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 font-medium text-gold hover:underline pointer-coarse:min-h-10"
				onclick={() => undo.take()}
				data-undo><Undo2 class="size-4" aria-hidden="true" />Undo</button
			>
			<button
				type="button"
				class="grid size-7 shrink-0 cursor-pointer place-items-center text-muted-foreground hover:text-foreground pointer-coarse:size-10"
				aria-label="Close this message"
				onclick={() => undo.close()}><X class="size-4" /></button
			>
		</div>
	{/key}
{/if}
