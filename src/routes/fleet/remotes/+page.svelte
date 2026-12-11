<script lang="ts">
	import type { CloudView } from '$lib/cloud';
	import { switchedOff, type FleetView } from '$lib/fleet';
	import AlreadyRemote from '$lib/components/wh/remotes/AlreadyRemote.svelte';
	import RemoteAccess from '$lib/components/wh/remotes/RemoteAccess.svelte';
	import SwitchedOff from '$lib/components/wh/fleet/SwitchedOff.svelte';

	/**
	 * Fleet → Remote control: reaching and running this ship from anywhere through the gateway
	 * it is connected to. The gateway itself is chosen and changed in Fleet → Membership, never
	 * here. The Gateway connection is the Fleet feature, so this lives in Fleet, behind its
	 * switch (/remotes, /settings/remote, /settings/fleet and /settings/cloud come here). When
	 * the fleet switched remote access off it says why instead; while it still runs, Pause stays.
	 */
	let { data } = $props();
	const membership = $derived(data.membership as FleetView | null);
	const off = $derived(switchedOff(membership, 'remotes'));
	const view = $derived(data.view as CloudView | null);
	const running = $derived(!!view && view.enabled && view.started && !!view.device);
	const active = $derived(membership?.gateways.find((g) => g.active) ?? null);
	const gatewayName = $derived(
		active?.name ?? (view ? (URL.parse(view.gateway)?.host ?? view.gateway) : 'the gateway')
	);
</script>

<svelte:head><title>Remote control · Fleet · Wheelhouse</title></svelte:head>

<div>
	<p class="mono-label flex gap-2">
		<a class="hover:text-foreground" href="/fleet">Fleet</a><span aria-hidden="true">›</span><span
			>Remote control</span
		>
	</p>
	<h1 class="mt-3 text-[2.5rem] leading-[1.05] text-balance" data-testid="panel-title">
		Remote <em class="text-gold">control</em>
	</h1>
	<p class="mt-1.5 max-w-prose text-muted-foreground">
		Reach and run this ship from anywhere, securely through {gatewayName}.
	</p>
</div>
{#if off}
	<SwitchedOff feature={off} fleet={membership?.fleet?.name ?? null} />
{/if}

{#if view && (!off || running)}
	<RemoteAccess {view} gateway={gatewayName} />
{:else if !view && data.gateway}
	<AlreadyRemote gateway={data.gateway} />
{/if}
