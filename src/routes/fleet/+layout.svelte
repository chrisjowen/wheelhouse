<script lang="ts">
	import { Lock } from '@lucide/svelte';
	import { page } from '$app/state';
	import type { FleetView } from '$lib/fleet';
	import { FLEET_PAGES } from '$lib/nav';

	/**
	 * Fleet: everything beyond this computer, and this
	 * ship's events, each its own page under Fleet in the menu. The Overview joins a fleet
	 * through a gateway, which every other Fleet page uses; until this ship has joined, those
	 * pages say so and point back to the Overview.
	 */
	let { data, children } = $props();
	const membership = $derived(data.membership as FleetView | null);
	const here = $derived(FLEET_PAGES.find((p) => p.href === page.url.pathname) ?? null);
	const locked = $derived(!!here?.needsGateway && membership?.state === 'not-joined');
	// Fleet → Chat fills the panel edge to edge, as Firstmate's own chat does: no page padding
	// and no card around the chat, which draws its own rail and frame.
	const bleed = $derived(page.url.pathname === '/fleet/chat' && !locked);
</script>

<svelte:head
	>{#if locked && here}<title>{here.label} · Fleet · Wheelhouse</title>{/if}</svelte:head
>

{#if bleed}
	<main class="flex h-[max(28rem,calc(100dvh-3.75rem-1px))] flex-col">{@render children()}</main>
{:else}
	<main class="px-4 py-6 sm:px-6 lg:px-10">
		<div class="surface px-5 py-6 sm:px-8 sm:py-8">
			{#if locked && here}
				<p class="mono-label">Fleet · {here.label}</p>
				<h1 class="mt-2 text-2xl">{here.label}</h1>
				<p
					class="mt-4 flex max-w-prose items-start gap-2.5 rounded-md border bg-muted/40 px-3.5 py-3 text-sm"
					data-testid="fleet-locked"
				>
					<Lock class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span
						>This ship has not joined a fleet yet. Join one in <a
							class="font-medium underline"
							href="/fleet">Fleet → Overview</a
						>: it sets the gateway {here.label} and every other Fleet page use.</span
					>
				</p>
			{:else}
				{@render children()}
			{/if}
		</div>
	</main>
{/if}
