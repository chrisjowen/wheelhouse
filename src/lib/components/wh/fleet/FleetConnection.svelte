<script lang="ts">
	import { ExternalLink, Ship } from '@lucide/svelte';
	import { tick } from 'svelte';
	import type { CloudView } from '$lib/cloud';
	import type { FleetView } from '$lib/fleet';
	import type { FleetsView } from '$lib/fleets';
	import { ago } from '$lib/format';
	import { Button } from '$lib/components/ui/button';
	import PanelHead from './panels/PanelHead.svelte';

	/**
	 * Fleet's first version: the Fleet overview, its one page. Not connected, a single
	 * Connect, which starts this computer's pairing and opens Fleetyard's approval; waiting
	 * for Fleetyard, the code its approval page should show; connected to the Gateway, a green
	 * light and the fleets the captain is in, which are made, joined and managed on Fleetyard.
	 * Disconnect revokes this computer there and deletes its key here.
	 */
	let {
		view,
		fleets,
		remote,
		busy,
		error,
		note,
		now,
		onact
	}: {
		view: FleetView;
		fleets: FleetsView;
		remote: CloudView | null;
		busy: string | null;
		error: string;
		note: string;
		now: number;
		onact: (action: string) => Promise<void>;
	} = $props();

	const pairing = $derived(view.pairing && !view.pairing.error ? view.pairing : null);
	const connected = $derived(view.state !== 'not-joined');
	const gatewayHost = $derived(URL.parse(view.gateway)?.host ?? view.gateway);
	const names = $derived(
		(fleets.list?.fleets ?? []).map((f) => (f.kind === 'personal' ? 'Just me' : f.name))
	);
	const remoteOn = $derived(!!remote && remote.enabled && remote.started && !!remote.device);
	let confirming = $state(false);

	const APPROVE = 'fleetyard-approve';
	const POPUP = 'popup,width=520,height=760';

	/** Fleetyard's approval, in a small window of its own beside this page. */
	function approve(uri: string) {
		const w = window.open(uri, APPROVE, POPUP);
		if (!w) window.open(uri, '_blank', 'noopener');
	}

	/**
	 * Connect: the window opens on the click itself (a window opened later is blocked), and is
	 * sent to Fleetyard's approval once the pairing has started; closed again if it did not.
	 */
	async function connect() {
		const w = window.open('', APPROVE, POPUP);
		await onact('join');
		await tick();
		if (pairing && w) w.location.href = pairing.verificationUri;
		else w?.close();
	}
</script>

<PanelHead kicker="Fleet" title="Fleet" gold="overview" testid="fleet-title" />

<section
	class="mt-6 max-w-2xl rounded-lg border bg-card px-5 py-5 sm:px-6"
	aria-labelledby="fleet-status"
	data-testid="fleet-connection"
	data-state={connected ? 'connected' : pairing ? 'waiting' : 'not-connected'}
>
	{#if connected}
		<h2 id="fleet-status" class="flex items-center gap-2.5 text-xl">
			<span class="size-2.5 rounded-full bg-success" aria-hidden="true"></span>Connected to the
			Gateway
		</h2>
		<p class="mt-2 text-sm">
			<span class="font-medium">{view.ship?.name ?? 'This computer'}</span> is connected through
			<span class="font-medium">{gatewayHost}</span>{#if view.ship?.pairedAt}{`, connected ${ago(
					view.ship.pairedAt,
					now
				)}`}{/if}.
			{#if remoteOn}
				Remote access is on: open it from anywhere on Fleetyard.
			{:else}
				Remote access is off: start it in <a class="underline" href="/settings/remote"
					>Settings → Remote access</a
				> to open this computer from anywhere.
			{/if}
		</p>
		{#if view.state === 'refused' || view.state === 'no-fleets'}
			<p class="mt-2 text-sm text-muted-foreground" data-testid="fleet-state-note">
				{view.state === 'refused'
					? 'The Gateway no longer knows this computer. Disconnect, then connect again.'
					: 'This Gateway has no fleets.'}
			</p>
		{/if}
	{:else if pairing}
		<h2 id="fleet-status" class="flex items-center gap-2.5 text-xl">
			<span class="size-2.5 animate-pulse rounded-full bg-gold" aria-hidden="true"></span>Waiting
			for Fleetyard…
		</h2>
		<p class="mt-2 text-sm">
			Finish connecting on Fleetyard: sign in, type the code <code
				class="tabular rounded bg-muted px-1.5 py-0.5 font-mono text-gold"
				data-testid="fleet-code">{pairing.userCode}</code
			>
			and approve this computer. Its fingerprint reads
			<code class="tabular">{pairing.fingerprint}</code>.
		</p>
		<div class="mt-4 flex flex-wrap gap-2">
			<Button onclick={() => approve(pairing.verificationUri)} data-testid="fleet-approve"
				><ExternalLink class="size-4" aria-hidden="true" />Open Fleetyard</Button
			>
			<Button variant="ghost" disabled={busy !== null} onclick={() => onact('cancel')}
				>Cancel</Button
			>
		</div>
	{:else}
		<h2 id="fleet-status" class="flex items-center gap-2.5 text-xl">
			<span class="size-2.5 rounded-full bg-muted-foreground" aria-hidden="true"></span>Not
			connected to the Gateway
		</h2>
		<p class="mt-2 text-sm">Connect this computer to reach it from anywhere and to join fleets.</p>
		<Button
			class="mt-4 bg-gold px-5 font-semibold text-background hover:bg-gold/90"
			size="lg"
			disabled={busy !== null}
			onclick={connect}
			data-testid="fleet-join">{busy === 'join' ? 'Connecting…' : 'Connect'}</Button
		>
		<p class="mt-3 text-xs text-muted-foreground">
			Opens Fleetyard ({gatewayHost}) to sign in and approve this computer.
		</p>
	{/if}

	{#if view.pairing?.error}
		<p class="mt-3 text-sm text-danger" role="alert">{view.pairing.error}</p>
	{/if}
	{#if view.error && connected}
		<p class="mt-3 text-sm text-muted-foreground" role="status">{view.error}</p>
	{/if}
	{#if fleets.error && connected}
		<p class="mt-3 text-sm text-danger" role="alert" data-testid="fleet-fleets-error">
			{fleets.error}
		</p>
	{/if}
	{#if error}<p class="mt-3 text-sm text-danger" role="alert">{error}</p>{/if}
	{#if note}<p class="mt-3 text-sm text-muted-foreground" role="status">{note}</p>{/if}
</section>

{#if connected}
	<section
		class="mt-4 flex max-w-2xl items-start gap-3 rounded-lg border bg-card px-5 py-4 text-sm sm:px-6"
		aria-label="Your fleets"
		data-testid="fleet-fleets"
	>
		<Ship class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
		<p>
			{#if names.length}
				In {#each names as name, i (i)}{#if i}{i === names.length - 1 ? ' and ' : ', '}{/if}<span
						class="font-medium">{name}</span
					>{/each}.
				<a class="underline" href="{view.gateway}/fleets" target="_blank" rel="noreferrer noopener"
					>Manage fleets on Fleetyard<ExternalLink
						class="ml-1 inline size-3.5 align-[-2px]"
						aria-hidden="true"
					/></a
				>
			{:else}
				No fleets yet.
				<a class="underline" href="{view.gateway}/fleets" target="_blank" rel="noreferrer noopener"
					>Join or create one on Fleetyard<ExternalLink
						class="ml-1 inline size-3.5 align-[-2px]"
						aria-hidden="true"
					/></a
				>
			{/if}
		</p>
	</section>

	<div class="mt-6 flex max-w-2xl flex-wrap items-center gap-2" data-testid="fleet-disconnect">
		{#if confirming}
			<span class="text-sm"
				>Disconnect this computer? Its key is deleted here and remote access stops.</span
			>
			<Button
				variant="destructive"
				size="sm"
				disabled={busy !== null}
				onclick={() => onact('leave').then(() => (confirming = false))}
				data-testid="fleet-leave-confirm"
				>{busy === 'leave' ? 'Disconnecting…' : 'Disconnect'}</Button
			>
			<Button
				variant="ghost"
				size="sm"
				disabled={busy !== null}
				onclick={() => (confirming = false)}>Stay connected</Button
			>
		{:else}
			<Button
				variant="outline"
				size="sm"
				disabled={busy !== null}
				onclick={() => (confirming = true)}
				data-testid="fleet-leave">Disconnect…</Button
			>
		{/if}
		<a
			class="ml-auto text-sm text-muted-foreground underline"
			href="{view.gateway}/account"
			target="_blank"
			rel="noreferrer noopener">Keys and devices on Fleetyard</a
		>
	</div>
{/if}
