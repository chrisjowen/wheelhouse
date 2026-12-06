<script lang="ts">
	import {
		BookMarked,
		Cloud,
		ExternalLink,
		Laptop,
		RadioTower,
		Server,
		UsersRound
	} from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import type { CloudPairingView } from '$lib/cloud';
	import type { FleetView } from '$lib/fleet';
	import { Button } from '$lib/components/ui/button';
	import FleetPairing from '$lib/components/wh/settings/FleetPairing.svelte';
	import FleetPanel from '$lib/components/wh/settings/FleetPanel.svelte';
	import PanelDetails from '../panels/PanelDetails.svelte';
	import PanelHead from '../panels/PanelHead.svelte';
	import FleetRail from './FleetRail.svelte';

	/**
	 * Fleet before this Mac is connected: what a fleet gives this ship, the three steps,
	 * and the first of them, connecting this Mac. Fleetyard approves it with the
	 * captain's passkey in a small window of its own (a passkey only works on its own
	 * site); then they make a fleet or join one. Nothing is made until they choose.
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

	/** Fleetyard's approval, in a small window of its own beside this page. */
	function approve() {
		if (!pairing) return;
		const w = window.open(
			pairing.verificationUri,
			'fleetyard-approve',
			'popup,width=520,height=760'
		);
		if (!w) window.open(pairing.verificationUri, '_blank', 'noopener');
	}

	const GIVES = [
		{
			icon: UsersRound,
			title: 'Your people, and their Firstmates',
			sub: 'Who is on, and whether their Firstmates are working. Their terminals stay theirs.'
		},
		{
			icon: BookMarked,
			title: 'One knowledge base',
			sub: 'Crews search what the team knows, and file what they learn.'
		},
		{
			icon: Cloud,
			title: 'Cloud machines',
			sub: 'A Firstmate that works while this computer sleeps, once an owner turns them on.',
			soon: true
		},
		{
			icon: RadioTower,
			title: 'Remote access stays yours',
			sub: 'Opening this ship from your phone is in Settings → Remote access, for you alone.'
		}
	];
</script>

<PanelHead
	kicker="Fleet · none yet"
	title="Beyond this"
	gold="computer"
	sub="A fleet gives this ship your people, cloud machines and one knowledge base. Nothing is made until you choose."
	testid="fleet-title"
/>

<FleetRail step={1} />

<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
	<section
		class="rounded-lg border border-gold/60 bg-gold/8 px-5 py-5 sm:px-6"
		aria-labelledby="fleet-connect-title"
		data-testid="fleet-join-card"
	>
		<p class="mono-label text-gold">Step 1</p>
		<h2 id="fleet-connect-title" class="mt-2 flex items-center gap-2.5 text-2xl">
			<Laptop class="size-5 text-gold" aria-hidden="true" />Connect this
			<em class="text-gold">Mac</em>
		</h2>
		{#if pairing}
			<p class="mt-2 text-sm">
				Fleetyard’s approval opens in a small window of its own: a passkey only works on its own
				site. Check the code and the fingerprint match, then approve.
			</p>
			<div class="mt-4 rounded-md border bg-card px-4 py-4"><FleetPairing {pairing} /></div>
			<div class="mt-4 flex flex-wrap gap-2">
				<Button onclick={approve} data-testid="fleet-approve"
					><ExternalLink class="size-4" aria-hidden="true" />Open Fleetyard’s approval</Button
				>
				<Button variant="outline" disabled={busy !== null} onclick={() => onact('cancel')}
					>Cancel</Button
				>
			</div>
		{:else}
			<p class="mt-2 text-sm">
				Wheelhouse acts on Fleetyard for you through this Mac’s pairing, so it comes first. You’ll
				see a code and the fingerprint words here, and approve them on Fleetyard with your passkey.
				Then you make a fleet or join one.
			</p>
			<Button
				class="mt-4"
				disabled={busy !== null}
				onclick={() => onact('join')}
				data-testid="fleet-join"
				><Laptop class="size-4" aria-hidden="true" />{busy === 'join'
					? 'Connecting…'
					: 'Connect this Mac'}</Button
			>
		{/if}
		<p class="mt-4 text-xs text-muted-foreground" data-testid="fleet-through">
			Through <span class="font-medium text-foreground">{gatewayName}</span> · {host}. With no fleet
			yet, this Mac joins none. Connecting reaches nothing from outside: remote access stays off
			until you start it.
		</p>
		{@render problems()}
	</section>

	<section aria-labelledby="fleet-gives-title" class="min-w-0">
		<h2 id="fleet-gives-title" class="section-label">What a fleet gives this ship</h2>
		<ul class="mt-3 divide-y divide-hair rounded-lg border bg-card text-sm">
			{#each GIVES as g (g.title)}
				<li class="flex items-start gap-3 px-4 py-3">
					<g.icon class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span
						><span class="block font-medium"
							>{g.title}{#if g.soon}<span
									class="ml-2 rounded border border-hair px-1.5 py-0.5 font-mono text-[0.65rem] tracking-wide text-muted-foreground uppercase"
									>Coming soon</span
								>{/if}</span
						><span class="block text-muted-foreground">{g.sub}</span></span
					>
				</li>
			{/each}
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
