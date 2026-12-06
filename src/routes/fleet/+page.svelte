<script lang="ts">
	import { mateName, mateNameMention } from '$lib/client/matenames.svelte';
	import {
		Anchor,
		BookMarked,
		Cloud,
		Hourglass,
		Lock,
		RadioTower,
		UsersRound
	} from '@lucide/svelte';
	import { page } from '$app/state';
	import { fleetAction, readFleet } from '$lib/client/fleet';
	import { currentFleet } from '$lib/client/live.svelte';
	import type { CloudView } from '$lib/cloud';
	import { poll } from '$lib/console';
	import {
		fleetKnowledgeCard,
		switchedOff,
		type FleetFeatureView,
		type FleetView
	} from '$lib/fleet';
	import { Button } from '$lib/components/ui/button';
	import AlreadyRemote from '$lib/components/wh/remotes/AlreadyRemote.svelte';
	import FleetFacts from '$lib/components/wh/settings/FleetFacts.svelte';
	import FleetFeatures from '$lib/components/wh/settings/FleetFeatures.svelte';
	import FleetPairing from '$lib/components/wh/settings/FleetPairing.svelte';
	import FleetPanel from '$lib/components/wh/settings/FleetPanel.svelte';
	import FleetJoinPanels from '$lib/components/wh/fleet/panels/FleetJoinPanels.svelte';
	import FleetOverviewPanels from '$lib/components/wh/fleet/panels/FleetOverviewPanels.svelte';
	import { fleetPanelsOn } from '$lib/fleetpanels';

	/**
	 * Fleet → Overview: not in a fleet, how to join one; in one, which fleet and the captain's
	 * place in it, this ship's remote access (Settings → Remote access) and Second mates, and what this ship may use,
	 * with why anything is off. Launching second mates is coming soon (lib/fleet.ts): the
	 * Second mates card says so, unless some already run in the cloud. Below, the gateways (the one in use is the one every Fleet page
	 * uses) and leaving. Only on this machine, never through the gateway, as Settings → Remote access.
	 */
	let { data } = $props();

	let fresh = $state<FleetView | null>(null);
	const view = $derived(fresh ?? (data.membership as FleetView | null));
	const remote = $derived(data.remote as CloudView | null);
	let busy = $state<string | null>(null);
	let error = $state('');
	let note = $state('');
	let now = $state(Date.now());

	const pairing = $derived(view?.pairing && !view.pairing.error ? view.pairing : null);
	const current = $derived(view?.gateways.find((g) => g.active) ?? null);
	const host = (url: string) => URL.parse(url)?.host ?? url;
	const gatewayName = $derived(
		view ? (current?.name ?? (view.fleetyard ? 'Fleetyard' : host(view.gateway))) : ''
	);
	const remotesOff = $derived(switchedOff(view, 'remotes'));
	const remoteOn = $derived(!!remote && remote.enabled && remote.started && !!remote.device);
	const knowledge = $derived(fleetKnowledgeCard(view));
	const panels = $derived(fleetPanelsOn(page.data));
	const snapshot = $derived(currentFleet());
	const cloudMates = $derived((snapshot?.secondMates ?? []).filter((m) => m.link));
	const cloudWork = $derived(cloudMates.reduce((n, m) => n + m.inFlight.length, 0));
	const matesLine = $derived(
		cloudMates.length === 1
			? `${mateNameMention(cloudMates[0].id)} runs on ${cloudMates[0].link?.status?.machine ?? cloudMates[0].link?.machine}.`
			: `${cloudMates.length} run in the cloud: ${cloudMates.map((m) => mateName(m.id)).join(', ')}.`
	);

	const STATES: Record<'refused' | 'unknown' | 'no-fleets', string> = {
		refused:
			'The gateway no longer lets this ship in its fleet. Leave in Settings → Remote access, then join again.',
		unknown: 'Paired. Asking the gateway which fleet this ship is in…',
		'no-fleets':
			'This gateway has no fleets, so there is nothing more to show here. Remote access works through it as before.'
	};

	async function read() {
		now = Date.now();
		fresh = (await readFleet()) ?? fresh;
	}

	async function act(action: string) {
		busy = action;
		error = '';
		note = '';
		const acted = await fleetAction(page.data.sessionToken as string, action);
		if (acted.view) fresh = acted.view;
		now = Date.now();
		error = acted.error;
		note = acted.note;
		busy = null;
	}

	// Each second while a Join waits for approval, every few while the gateway is being asked,
	// else twice a minute; not while the tab is hidden, and at once when it is shown again.
	$effect(() => {
		if (!view) return;
		return poll({
			load: read,
			intervalMs: pairing ? 1000 : view.state === 'unknown' ? 3000 : 30_000,
			immediate: false,
			onresult: () => {},
			onerror: () => {},
			doc: document
		});
	});
</script>

<svelte:head><title>Fleet · Wheelhouse</title></svelte:head>

{#if !view}
	<h1 class="text-2xl">Fleet</h1>
	{#if data.relayGateway}<AlreadyRemote gateway={data.relayGateway} />{/if}
{:else if view.state === 'not-joined' && panels}
	<FleetJoinPanels
		{view}
		{pairing}
		{busy}
		{gatewayName}
		host={host(view.gateway)}
		onact={act}
		onchange={(v) => (fresh = v)}
		{problems}
	/>
{:else if view.state === 'not-joined'}
	<p class="mono-label">Fleet</p>
	<h1 class="mt-2 text-[2.1rem] leading-tight">Beyond this <em class="text-gold">computer</em></h1>
	<p class="mt-2 max-w-prose text-muted-foreground">
		A fleet is how this ship reaches beyond this computer. Everyone has a fleet of their own on
		Fleetyard; a company’s fleet adds its teams.
	</p>

	<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
		<section
			class="rounded-lg border border-gold/60 bg-card px-5 py-5 sm:px-6"
			aria-labelledby="fleet-join-title"
			data-testid="fleet-join-card"
		>
			{#if pairing}
				<p class="mono-label">Waiting for approval</p>
				<div class="mt-3"><FleetPairing {pairing} /></div>
				<div class="mt-4">
					<Button variant="outline" size="sm" disabled={busy !== null} onclick={() => act('cancel')}
						>Cancel</Button
					>
				</div>
			{:else}
				<p class="mono-label">One step</p>
				<h2 id="fleet-join-title" class="mt-2 text-2xl">Join a <em class="text-gold">fleet</em></h2>
				<p class="mt-2 text-sm">
					Sign in on the gateway and approve this ship with your passkey. If your company has a
					fleet and you’re invited, you choose it there.
				</p>
				<Button
					class="mt-4"
					disabled={busy !== null}
					onclick={() => act('join')}
					data-testid="fleet-join"
					><Anchor class="size-4" aria-hidden="true" />{busy === 'join'
						? 'Joining…'
						: 'Join a fleet'}</Button
				>
			{/if}
			<p class="mt-4 text-xs text-muted-foreground" data-testid="fleet-through">
				Through <span class="font-medium text-foreground">{gatewayName}</span> · {host(
					view.gateway
				)}. Another gateway (your own, or one for testing) is chosen under
				<a class="underline" href="#gateways">Gateways</a> below. Every Fleet page uses the gateway set
				here. Joining reaches nothing from outside: remote access stays off until you start it.
			</p>
			{@render problems()}
		</section>

		<section aria-labelledby="fleet-gives-title">
			<h2 id="fleet-gives-title" class="mono-label">What a fleet gives this ship</h2>
			<ul class="mt-3 grid gap-4 text-sm">
				<li class="flex items-start gap-3">
					<RadioTower class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span
						><span class="block font-medium">Reach this ship from anywhere</span><span
							class="block text-muted-foreground"
							>Your phone or another computer opens this Wheelhouse through the gateway. Off until
							you start it.</span
						></span
					>
				</li>
				<li class="flex items-start gap-3">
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
				<li class="flex items-start gap-3">
					<UsersRound class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span
						><span class="block font-medium">With a company fleet, your team</span><span
							class="block text-muted-foreground"
							>The fleet decides what this ship may use, and says why when something is off.</span
						></span
					>
				</li>
			</ul>
		</section>
	</div>
	<FleetPanel {view} onchange={(v) => (fresh = v)} />
{:else if panels}
	<FleetOverviewPanels
		{view}
		{remote}
		{now}
		{busy}
		{gatewayName}
		{remotesOff}
		{knowledge}
		onact={act}
		onchange={(v) => (fresh = v)}
		notes={overviewNotes}
		{locked}
	/>
{:else}
	<div class="flex flex-wrap items-end justify-between gap-3">
		<div class="min-w-0">
			<p class="mono-label" data-testid="fleet-kicker">
				{view.fleet
					? `Fleet · ${view.fleet.kind === 'personal' ? 'your own fleet' : view.fleet.name}`
					: 'Fleet'}
			</p>
			<h1 class="mt-2 text-[2.1rem] leading-tight text-balance" data-testid="fleet-title">
				{#if view.fleet?.kind === 'company'}{view.fleet.name}
					<em class="text-gold">fleet</em>{:else if view.fleet}Your <em class="text-gold">fleet</em
					>{:else}This <em class="text-gold">ship</em>{/if}
			</h1>
		</div>
		<Button
			variant="outline"
			size="sm"
			disabled={busy !== null}
			onclick={() => act('check')}
			data-testid="fleet-check">{busy === 'check' ? 'Checking…' : 'Check now'}</Button
		>
	</div>

	<div class="mt-4"><FleetFacts {view} {now} /></div>
	{#if view.state !== 'joined'}
		<p
			class="mt-4 max-w-prose text-sm {view.state === 'refused'
				? 'text-danger'
				: 'text-muted-foreground'}"
			data-testid="fleet-state-note"
		>
			{STATES[view.state]}
		</p>
	{/if}
	{#if view.error}
		<p
			class="mt-3 text-sm {view.state === 'joined' ? 'text-muted-foreground' : 'text-danger'}"
			role={view.state === 'joined' ? 'status' : 'alert'}
		>
			{view.state === 'joined' ? `Showing the last answer. ${view.error}` : view.error}
		</p>
	{/if}
	{@render problems()}

	<h2 class="section-label mt-8">This ship</h2>
	<div class="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
		{#if remotesOff}
			{@render locked(
				'/settings/remote',
				RadioTower,
				'Remote access',
				remotesOff,
				'fleet-card-remotes'
			)}
		{:else if remote}
			<a
				class="block rounded-lg border bg-card px-4 py-4 hover:bg-muted/40"
				href="/settings/remote"
				data-testid="fleet-card-remotes"
			>
				<span class="flex items-center gap-2.5 font-medium">
					<RadioTower class="size-4 text-muted-foreground" aria-hidden="true" />Remote access
				</span>
				<span class="mt-2 block text-sm"
					>{remoteOn
						? `On. This ship is reachable through ${gatewayName}.`
						: 'Off. Start it to open this ship from your phone or another computer.'}</span
				>
				<span class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
					<span
						class="size-2 rounded-full {remoteOn && remote.state === 'online'
							? 'bg-success'
							: remoteOn
								? 'bg-warning'
								: 'bg-muted-foreground'}"
						aria-hidden="true"
					></span>
					{remoteOn
						? remote.state === 'online'
							? `${remote.sessions.length} ${remote.sessions.length === 1 ? 'session' : 'sessions'} seen`
							: 'Connecting'
						: 'Stopped'}
				</span>
			</a>
		{/if}
		{#if !cloudMates.length}
			<a
				class="block rounded-lg border border-dashed bg-card px-4 py-4 hover:bg-muted/40"
				href="/fleet/mates"
				data-testid="fleet-card-mates"
				data-soon="true"
			>
				<span class="flex items-center gap-2.5 font-medium">
					<Cloud class="size-4 text-muted-foreground" aria-hidden="true" />Second mates
					<Hourglass class="ml-auto size-3.5 text-muted-foreground" aria-hidden="true" />
				</span>
				<span class="mt-2 block text-sm text-muted-foreground"
					>Coming soon: a Firstmate on a cloud machine that works while this computer sleeps.</span
				>
			</a>
		{:else}
			<a
				class="block rounded-lg border bg-card px-4 py-4 hover:bg-muted/40"
				href="/fleet/mates"
				data-testid="fleet-card-mates"
			>
				<span class="flex items-center gap-2.5 font-medium">
					<Cloud class="size-4 text-muted-foreground" aria-hidden="true" />Second mates
				</span>
				<span class="mt-2 block text-sm">{matesLine}</span>
				<span class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
					<span
						class="size-2 rounded-full {cloudMates.length ? 'bg-sea' : 'bg-muted-foreground'}"
						aria-hidden="true"
					></span>
					{cloudMates.length
						? `${cloudWork} ${cloudWork === 1 ? 'task' : 'tasks'} under way`
						: 'On demand'}
				</span>
			</a>
		{/if}
	</div>

	{#if knowledge}
		<h2 class="section-label mt-8">
			{view.fleet?.teams.length === 1 ? view.fleet.teams[0].name : 'Your team'}
		</h2>
		<div class="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
			{#if knowledge.off}
				{@render locked(
					'/fleet/knowledge',
					BookMarked,
					'Knowledge',
					knowledge.off,
					'fleet-card-knowledge'
				)}
			{:else}
				<a
					class="block rounded-lg border bg-card px-4 py-4 hover:bg-muted/40"
					href="/fleet/knowledge"
					data-testid="fleet-card-knowledge"
				>
					<span class="flex items-center gap-2.5 font-medium">
						<BookMarked class="size-4 text-muted-foreground" aria-hidden="true" />Knowledge
					</span>
					<span class="mt-2 block text-sm"
						>The team’s dev portal: its services and APIs, and how each touches you.</span
					>
				</a>
			{/if}
		</div>
	{/if}

	{#if view.state === 'joined'}
		<section class="mt-8 max-w-2xl rounded-lg border bg-card px-4 py-4">
			<FleetFeatures {view} />
		</section>
	{/if}

	<FleetPanel {view} onchange={(v) => (fresh = v)} />
{/if}

{#snippet locked(
	href: string,
	Icon: typeof Cloud,
	label: string,
	off: FleetFeatureView,
	testid: string
)}
	<a
		class="block rounded-lg border border-dashed bg-card px-4 py-4 hover:bg-muted/40"
		{href}
		data-testid={testid}
		data-locked="true"
	>
		<span class="flex items-center gap-2.5 font-medium">
			<Icon class="size-4 text-muted-foreground" aria-hidden="true" />{label}
			<Lock class="ml-auto size-3.5 text-muted-foreground" aria-label="Switched off" />
		</span>
		<span class="mt-2 block text-sm text-muted-foreground">{off.note}</span>
		{#if off.why}<span class="mt-1 block text-sm text-muted-foreground italic">“{off.why}”</span
			>{/if}
		{#if off.reason}<code
				class="mt-2 inline-block rounded border border-hair px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
				>{off.reason}</code
			>{/if}
	</a>
{/snippet}

{#snippet overviewNotes()}
	{#if view && view.state !== 'joined' && view.state !== 'not-joined'}
		<p
			class="mt-4 max-w-prose text-sm {view.state === 'refused'
				? 'text-danger'
				: 'text-muted-foreground'}"
			data-testid="fleet-state-note"
		>
			{STATES[view.state]}
		</p>
	{/if}
	{#if view?.error}
		<p
			class="mt-3 text-sm {view.state === 'joined' ? 'text-muted-foreground' : 'text-danger'}"
			role={view.state === 'joined' ? 'status' : 'alert'}
		>
			{view.state === 'joined' ? `Showing the last answer. ${view.error}` : view.error}
		</p>
	{/if}
	{@render problems()}
{/snippet}

{#snippet problems()}
	{#if view?.pairing?.error}
		<p class="mt-3 text-sm text-danger" role="alert">{view.pairing.error}</p>
	{/if}
	{#if error}<p class="mt-3 text-sm text-danger" role="alert">{error}</p>{/if}
	{#if note}<p class="mt-3 text-sm text-muted-foreground" role="status">{note}</p>{/if}
{/snippet}
