<script lang="ts">
	import { ShipWheel } from '@lucide/svelte';
	import type { FleetView } from '$lib/fleet';
	import AlreadyRemote from '$lib/components/wh/remotes/AlreadyRemote.svelte';
	import FleetPanel from '$lib/components/wh/settings/FleetPanel.svelte';
	import SettingsNav from '$lib/components/wh/settings/SettingsNav.svelte';
	import { Monitor } from '@lucide/svelte';
	import { page } from '$app/state';
	import { fleetPanelsOn } from '$lib/fleetpanels';
	import FleetFacts from '$lib/components/wh/settings/FleetFacts.svelte';
	import PanelDetails from '$lib/components/wh/fleet/panels/PanelDetails.svelte';
	import PanelPill from '$lib/components/wh/fleet/panels/PanelPill.svelte';

	/**
	 * Join a fleet through a gateway, see what this ship may use there, and leave. Joining and the
	 * fleet itself are Fleet's: this keeps the gateways, and leaving, which Fleet → Overview shows too.
	 */
	let { data } = $props();
	const panels = $derived(fleetPanelsOn(page.data));
	const view = $derived(data.view as FleetView | null);
	const STATE: Record<FleetView['state'], { tone: 'ok' | 'idle' | 'trouble'; text: string }> = {
		joined: { tone: 'ok', text: 'Joined' },
		'not-joined': { tone: 'idle', text: 'Not in a fleet' },
		unknown: { tone: 'idle', text: 'Asking the gateway' },
		'no-fleets': { tone: 'idle', text: 'No fleets on this gateway' },
		refused: { tone: 'trouble', text: 'Refused by the gateway' }
	};
</script>

<svelte:head><title>Fleet · Wheelhouse</title></svelte:head>

<main class="px-4 py-6 sm:px-6 lg:px-10">
	<div class="surface px-5 py-6 sm:px-8 sm:py-8">
		<SettingsNav />
		{#if panels}
			<div class="mt-6 flex flex-wrap items-end justify-between gap-3">
				<div class="min-w-0">
					<p class="mono-label">Settings · Fleet</p>
					<h1 class="mt-2 text-[2.1rem] leading-tight">
						Fleet <em class="text-gold">settings</em>
					</h1>
					<p class="mt-1 text-sm text-muted-foreground">
						The gateways this ship uses, and leaving.
					</p>
				</div>
				{#if view}<PanelPill
						tone={STATE[view.state].tone}
						text={view.fleet
							? `${STATE[view.state].text} · ${view.fleet.kind === 'personal' ? 'your own fleet' : view.fleet.name}`
							: STATE[view.state].text}
						testid="settings-fleet-state"
					/>{/if}
			</div>
		{:else}
			<h1 class="mt-6 text-2xl">Fleet</h1>
		{/if}
		<p
			class="mt-3 flex max-w-prose items-start gap-2.5 rounded-md border bg-muted/40 px-3.5 py-3 text-sm"
			data-testid="fleet-moved"
		>
			<ShipWheel class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<span
				>Your fleet has its own place now: <a class="font-medium underline" href="/fleet">Fleet</a>
				in the menu shows {(data.view as FleetView | null)?.state === 'not-joined'
					? 'how to join'
					: 'which fleet you’re in, what this ship may use and why anything is off'}, with the
				gateway every Fleet page uses. Gateways and leaving are here too.</span
			>
		</p>
		{#if panels && view}
			{#if view.ship}
				<section
					class="mt-6 flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3"
					data-testid="settings-fleet-ship"
				>
					<span class="min-w-0 flex-1">
						<span class="block font-medium">{view.ship.name}</span>
						<span class="block text-xs text-muted-foreground"
							>This ship{view.fleet?.role ? ` · ${view.fleet.role}` : ''}</span
						>
					</span>
					<PanelPill tone={STATE[view.state].tone} text={STATE[view.state].text} />
				</section>
			{/if}
			<FleetPanel {view} />
			<PanelDetails summary="Pairing details" icon={Monitor} testid="settings-fleet-facts">
				<FleetFacts {view} now={Date.now()} />
			</PanelDetails>
		{:else if data.view}<FleetPanel
				view={data.view as FleetView}
			/>{:else if data.gateway}<AlreadyRemote gateway={data.gateway} />{/if}
	</div>
</main>
