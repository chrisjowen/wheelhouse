<script lang="ts">
	import { page } from '$app/state';

	/**
	 * A page that could not be shown, inside Wheelhouse's own frame: what went wrong in its
	 * words, and where to go about it when the error says (a plugin that is off, say).
	 */
	const action = $derived(page.error?.action ?? null);
</script>

<svelte:head
	><title>{page.status === 404 ? 'Not here' : 'Something went wrong'} · Wheelhouse</title
	></svelte:head
>

<main class="px-4 py-6 sm:px-6 lg:px-10">
	<div class="surface px-5 py-6 sm:px-8 sm:py-8" data-testid="error-page">
		<p class="mono-label">{page.status === 404 ? 'Not here' : `Error ${page.status}`}</p>
		<h1 class="mt-2 max-w-prose text-2xl text-balance">
			{page.error?.message ?? 'Wheelhouse could not show this page.'}
		</h1>
		<div class="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
			{#if action}
				<a
					class="inline-flex min-h-9 items-center rounded-md border border-gold/60 bg-card px-3.5 font-medium hover:bg-muted/40"
					href={action.href}
					data-testid="error-action">{action.label}</a
				>
			{/if}
			<a class="text-muted-foreground underline hover:text-foreground" href="/">Back to Firstmate</a
			>
		</div>
	</div>
</main>
