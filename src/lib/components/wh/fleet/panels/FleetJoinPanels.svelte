<script lang="ts">
	import { Anchor, Cloud, Laptop, RadioTower, Server, ShipWheel, UsersRound } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import type { CloudPairingView } from '$lib/cloud';
	import type { FleetView } from '$lib/fleet';
	import { Button } from '$lib/components/ui/button';
	import FleetPairing from '$lib/components/wh/settings/FleetPairing.svelte';
	import FleetPanel from '$lib/components/wh/settings/FleetPanel.svelte';
	import PanelDetails from './PanelDetails.svelte';
	import PanelHead from './PanelHead.svelte';
	import PanelMap from './PanelMap.svelte';

	/**
	 * Fleet before this ship joins one, as panels (the `fleetPanels` flag): the link
	 * not made yet, drawn; one step to make it; what it gives; the gateways folded away.
	 */
	let {
		view,
		pairing,
		busy,
		gatewayName,
		host,
		onact,
		onchange,
		problems
	}: {
		view: FleetView;
		pairing: CloudPairingView | null;
		busy: string | null;
		gatewayName: string;
		host: string;
		onact: (action: string) => void;
		onchange: (v: FleetView) => void;
		problems: Snippet;
	} = $props();
</script>

<PanelHead
	kicker="Fleet"
	title="Beyond this"
	gold="computer"
	sub="A fleet is how this ship reaches beyond this computer. Everyone has a fleet of their own on Fleetyard; a company’s fleet adds its teams."
	testid="fleet-title"
/>

<div class="mt-6">
	<PanelMap
		label="This ship is not in a fleet yet"
		off
		chain={[
			{ label: 'This ship', sub: 'This computer', icon: Laptop },
			{
				label: gatewayName,
				sub: pairing ? 'Waiting for approval' : 'Not joined yet',
				icon: ShipWheel,
				faint: true
			}
		]}
	/>
</div>

<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
	<section
		class="rounded-lg border border-gold/60 bg-gold/8 px-5 py-5 sm:px-6"
		aria-labelledby="fleet-join-title"
		data-testid="fleet-join-card"
	>
		{#if pairing}
			<p class="mono-label text-gold">Waiting for approval</p>
			<div class="mt-3"><FleetPairing {pairing} /></div>
			<div class="mt-4">
				<Button variant="outline" size="sm" disabled={busy !== null} onclick={() => onact('cancel')}
					>Cancel</Button
				>
			</div>
		{:else}
			<p class="mono-label text-gold">One step</p>
			<h2 id="fleet-join-title" class="mt-2 text-2xl">Join a <em class="text-gold">fleet</em></h2>
			<p class="mt-2 text-sm">
				Sign in on the gateway and approve this ship with your passkey. If your company has a fleet
				and you’re invited, you choose it there.
			</p>
			<Button
				class="mt-4"
				disabled={busy !== null}
				onclick={() => onact('join')}
				data-testid="fleet-join"
				><Anchor class="size-4" aria-hidden="true" />{busy === 'join'
					? 'Joining…'
					: 'Join a fleet'}</Button
			>
		{/if}
		<p class="mt-4 text-xs text-muted-foreground" data-testid="fleet-through">
			Through <span class="font-medium text-foreground">{gatewayName}</span> · {host}. Joining
			reaches nothing from outside: remote access stays off until you start it.
		</p>
		{@render problems()}
	</section>

	<section aria-labelledby="fleet-gives-title" class="min-w-0">
		<h2 id="fleet-gives-title" class="section-label">What a fleet gives this ship</h2>
		<ul class="mt-3 divide-y divide-hair rounded-lg border bg-card text-sm">
			<li class="flex items-start gap-3 px-4 py-3">
				<RadioTower class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span
					><span class="block font-medium">Reach this ship from anywhere</span><span
						class="block text-muted-foreground"
						>Your phone or another computer opens this Wheelhouse through the gateway. Off until you
						start it.</span
					></span
				>
			</li>
			<li class="flex items-start gap-3 px-4 py-3">
				<Cloud class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span
					><span class="block font-medium"
						>Second mates on demand <span
							class="ml-1 rounded border border-hair px-1.5 py-0.5 font-mono text-[0.65rem] tracking-wide text-muted-foreground uppercase"
							>Coming soon</span
						></span
					><span class="block text-muted-foreground"
						>A Firstmate on a cloud machine works while this computer sleeps.</span
					></span
				>
			</li>
			<li class="flex items-start gap-3 px-4 py-3">
				<UsersRound class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span
					><span class="block font-medium">With a company fleet, your team</span><span
						class="block text-muted-foreground"
						>The fleet decides what this ship may use, and says why when something is off.</span
					></span
				>
			</li>
		</ul>
		<PanelDetails
			summary="Gateways"
			hint={gatewayName}
			icon={Server}
			testid="fleet-details-gateways"
		>
			<FleetPanel {view} {onchange} />
		</PanelDetails>
	</section>
</div>
