<script lang="ts">
	import { page } from '$app/state';
	import { Monitor, Ship } from '@lucide/svelte';
</script>

<svelte:head><title>Firstmate not set up · Wheelhouse</title></svelte:head>

<div class="min-h-dvh bg-background">
	<header class="border-b bg-header">
		<div class="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6 lg:px-10">
			<Ship class="size-5 text-brass" aria-hidden="true" />
			<p class="font-display text-lg">Wheelhouse</p>
			{#if page.data.fleetyard}
				<a
					class="ml-auto text-sm text-sea hover:underline"
					href={page.data.fleetyard}
					data-fleetyard>Back to Fleetyard</a
				>
			{/if}
		</div>
	</header>
	<main class="px-4 py-6 sm:px-6 lg:px-10">
		<div class="surface px-5 py-6 sm:px-8 sm:py-8" data-testid="setup-elsewhere">
			<p class="mono-label">Not set up yet</p>
			<h1 class="mt-2 max-w-prose text-2xl text-balance">
				Firstmate isn’t set up on this computer yet.
			</h1>
			<p class="mt-3 max-w-prose text-muted-foreground">
				Wheelhouse is running there, but it has no Firstmate to show you. Setting it up picks a
				folder, installs tools and signs an agent in on that computer, so it only runs there, not
				from another device.
			</p>
			<div class="mt-5 flex max-w-prose gap-3 rounded-md border bg-card px-4 py-3 text-sm">
				<Monitor class="mt-0.5 size-4 shrink-0 text-sea" aria-hidden="true" />
				<p>
					On that computer, run <span class="font-mono">wheelhouse open</span> in a terminal (or
					open the address Wheelhouse printed when it started) and follow
					<span class="font-medium">Set up Firstmate</span>. When it’s done, come back here.
				</p>
			</div>
			<div class="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
				<a
					class="inline-flex min-h-9 items-center rounded-md border border-gold/60 bg-card px-3.5 font-medium hover:bg-muted/40"
					href="/"
					data-testid="setup-elsewhere-again">Check again</a
				>
			</div>
		</div>
	</main>
</div>
