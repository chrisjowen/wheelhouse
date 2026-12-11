<script lang="ts">
	import { Monitor } from '@lucide/svelte';
	import type { CloudView } from '$lib/cloud';
	import { switchedOff, type FleetView } from '$lib/fleet';
	import AlreadyRemote from '$lib/components/wh/remotes/AlreadyRemote.svelte';
	import RemotesPanel from '$lib/components/wh/remotes/RemotesPanel.svelte';
	import SwitchedOff from '$lib/components/wh/fleet/SwitchedOff.svelte';
	import PanelDetails from '$lib/components/wh/fleet/panels/PanelDetails.svelte';
	import PanelHead from '$lib/components/wh/fleet/panels/PanelHead.svelte';
	import RemotesPanels from '$lib/components/wh/fleet/panels/RemotesPanels.svelte';
	import FleetFacts from '$lib/components/wh/settings/FleetFacts.svelte';
	import FleetPanel from '$lib/components/wh/settings/FleetPanel.svelte';
	import { page } from '$app/state';
	import { fleetPanelsOn } from '$lib/fleetpanels';

	/**
	 * Fleet → Remotes: reaching this ship from anywhere, and the pairing with the gateway that
	 * carries it (the gateways, the devices, the keys, and leaving). The Gateway connection is
	 * the Fleet feature, so this lives in Fleet, behind its switch (/remotes, /settings/remote,
	 * /settings/fleet and /settings/cloud come here). When the fleet switched remote access off
	 * it says why instead; while remote access still runs, Stop stays below.
	 */
	let { data } = $props();
	const membership = $derived(data.membership as FleetView | null);
	const off = $derived(switchedOff(membership, 'remotes'));
	const view = $derived(data.view as CloudView | null);
	const panels = $derived(fleetPanelsOn(page.data));
	const running = $derived(!!view && view.enabled && view.started && !!view.device);
</script>

<svelte:head><title>Remotes · Fleet · Wheelhouse</title></svelte:head>

<div>
	{#if panels}
		<PanelHead
			kicker="Fleet · Remotes"
			title="Reach this ship from"
			gold="anywhere"
			sub="Any browser opens this Wheelhouse through the gateway; everything keeps running on this machine."
		/>
	{:else}
		<p class="mono-label">Fleet · Remotes</p>
		<h1 class="mt-2 text-2xl">Reach this ship from <em class="text-gold">anywhere</em></h1>
	{/if}
</div>
{#if off}
	<SwitchedOff feature={off} fleet={membership?.fleet?.name ?? null} />
{/if}
{#if view}
	{#if panels && (!off || running)}
		<RemotesPanels {view} />
	{:else if !off || running}
		<p class="mt-3 max-w-prose text-sm text-muted-foreground">
			Reach this Wheelhouse from any browser through a Wheelhouse Cloud gateway. Firstmate, its crew
			and this page keep running on this machine; the gateway only carries the connection, which
			this machine opens to it. Remote access is off until you start it here.
		</p>
		<RemotesPanel {view} />
	{/if}
{:else if data.gateway}
	<AlreadyRemote gateway={data.gateway} />
{/if}

{#if membership}
	<section class="mt-10" aria-labelledby="remote-pairing" data-testid="remote-pairing">
		<h2 id="remote-pairing" class="section-label">Pairing</h2>
		<p class="mt-2 max-w-prose text-sm text-muted-foreground">
			The gateway this ship is paired with carries remote access and the rest of Fleet. Pairing
			stays when Fleet is turned off.
		</p>
		<FleetPanel view={membership} />
		<PanelDetails summary="Pairing details" icon={Monitor} testid="settings-fleet-facts">
			<FleetFacts view={membership} now={Date.now()} />
		</PanelDetails>
	</section>
{/if}
