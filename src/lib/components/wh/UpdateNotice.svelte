<script lang="ts">
	import { updated } from '$app/state';
	import { Button } from '$lib/components/ui/button';

	/**
	 * Under the header, once a newer build of Wheelhouse is being served than
	 * the one this page runs (lib/client/appupdate.ts): reloading picks it up.
	 */
</script>

<div aria-live="polite">
	{#if updated.current}
		<div
			class="flex min-h-9 items-center gap-2.5 border-b bg-primary/5 px-4 py-1.5 text-sm sm:px-6 lg:px-10"
			data-update-notice
		>
			<span class="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
			<span class="min-w-0 flex-1"
				><span class="font-medium">A new version of Wheelhouse is ready.</span>
				<span class="text-muted-foreground max-sm:hidden">Reload to start using it.</span></span
			>
			<Button size="sm" onclick={() => location.reload()}>Reload</Button>
		</div>
	{/if}
</div>
