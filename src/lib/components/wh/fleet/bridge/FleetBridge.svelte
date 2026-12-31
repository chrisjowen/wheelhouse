<script lang="ts">
	import { AppWindow, Lock, Monitor, RadioTower, Share2, Ship, Users } from '@lucide/svelte';
	import { tick, type Snippet } from 'svelte';
	import { page } from '$app/state';
	import type { CloudView } from '$lib/cloud';
	import {
		fleetTab,
		switchedOff,
		type FleetTab,
		type FleetView,
		type JoinedFleet
	} from '$lib/fleet';
	import { crewOf, memberRole, type CrewMember } from '$lib/fleetmembers';
	import type {
		FleetEntry,
		FleetMachines,
		FleetPeople,
		FleetsResult,
		FleetsView
	} from '$lib/fleets';
	import { ago } from '$lib/format';
	import { SHARE_GROUPS, type ShareView } from '$lib/shipevents';
	import { Button } from '$lib/components/ui/button';
	import AlreadyRemote from '$lib/components/wh/remotes/AlreadyRemote.svelte';
	import RemoteAccess from '$lib/components/wh/remotes/RemoteAccess.svelte';
	import RemoteMap from '$lib/components/wh/remotes/RemoteMap.svelte';
	import PanelDetails from '../panels/PanelDetails.svelte';
	import SwitchedOff from '../SwitchedOff.svelte';
	import GatewayCard from '../membership/GatewayCard.svelte';
	import ShareCard from '../membership/ShareCard.svelte';
	import Members from '../members/Members.svelte';
	import ConnectStep from './ConnectStep.svelte';
	import FleetChart from './FleetChart.svelte';

	/**
	 * Fleet, one page (the Bridge): where this Mac connects, its crew, remote control and what it
	 * shares, all at once. Across the top, two instruments: the Fleet chart (This Mac → the
	 * gateway → the fleets → the crew's ships, live, with chips for the connection, sharing and
	 * the fleets that open their tab in the side rail) and the Remote control card (on or paused,
	 * the way a browser reaches this Mac, its passkeys, sessions and security). Before this Mac
	 * is connected, the chart shows what connecting reaches as a ghost, with the one step to
	 * take (choose a gateway, Connect, or paste the pairing key), and the Remote control card
	 * what connecting gives (a key that joined a fleet as it connected says so, with the way to
	 * it); below, where the crew will show and the gateways. Connected, the
	 * crew of the fleet the captain is looking at (or No fleets yet, with Create and Join on the
	 * gateway), and beside it the side rail: Ship events (what members' ships sent), Sharing
	 * (what this ship tells its fleets) and Gateway & fleets (the fleets, the Gateway card, and
	 * This computer with Disconnect). `?tab=` opens a tab; `?tab=remote` brings the Remote
	 * control card into view. Only on this machine, never through the gateway.
	 */
	let {
		view,
		fleets,
		remote,
		relayGateway,
		fleet,
		people,
		machines,
		busy,
		error,
		note,
		now,
		onact,
		onchange,
		joined = $bindable([])
	}: {
		view: FleetView;
		fleets: FleetsView;
		remote: CloudView | null;
		/** The gateway, when this page is reached through it (remote control has no controls then). */
		relayGateway: string | null;
		/** The team fleet whose crew shows, with its people and machines from the gateway. */
		fleet: FleetEntry | null;
		people: FleetsResult<FleetPeople> | null;
		machines: FleetsResult<FleetMachines> | null;
		busy: string | null;
		error: string;
		note: string;
		now: number;
		onact: (action: string, extra?: Record<string, unknown>) => Promise<boolean>;
		onchange: (view: FleetView) => void;
		/** The fleets the pairing key just pasted joined, until the captain goes on to one. */
		joined?: JoinedFleet[];
	} = $props();

	const connected = $derived(view.state !== 'not-joined');
	const noGateway = $derived(!connected && view.gatewaySet === false);
	let pasting = $state(false);
	let confirming = $state(false);

	const current = $derived(view.gateways.find((g) => g.active) ?? null);
	const host = (url: string) => URL.parse(url)?.host ?? url;
	const gatewayName = $derived(
		current?.name ?? (view.fleetyard ? 'Fleetyard' : host(view.gateway))
	);
	const machine = $derived(view.ship?.name ?? 'This computer');
	const teamFleets = $derived((fleets.list?.fleets ?? []).filter((f) => f.kind === 'company'));
	const inFleet = $derived(connected && !!fleet && !!people);
	const stage = $derived(
		connected ? 'connected' : noGateway ? 'no-gateway' : pasting ? 'waiting' : 'not-connected'
	);

	// The crew shown, for the chart; the chart and the crew below light, open and pause together.
	const crew = $derived<CrewMember[]>(
		inFleet && people?.ok
			? crewOf(people.value, machines?.ok ? machines.value : null)
			: ([] as CrewMember[])
	);
	let live = $state(true);
	let open = $state<string | null>(null);
	let flash = $state(new Set<string>());
	let hover = $state<string | null>(null);

	// Remote control and sharing, as their cards last saw them.
	let remoteSeen = $state<CloudView | null>(null);
	const remoteView = $derived(remoteSeen ?? remote);
	const remoteOn = $derived(
		!!remoteView && remoteView.enabled && remoteView.started && !!remoteView.device
	);
	const remotesOff = $derived(switchedOff(view, 'remotes'));
	let share = $state<ShareView | null>(null);
	const shared = $derived(share ? SHARE_GROUPS.filter((g) => share!.settings.groups[g]).length : 0);

	// The tab a link asked for (`?tab=`), until the captain picks another. Remote control is a
	// card of its own: asking for it brings the card into view.
	const asked = $derived(fleetTab(page.url.searchParams.get('tab')));
	let chosen = $state<FleetTab | null>(null);
	$effect(() => {
		void asked;
		chosen = null;
		if (asked === 'remote')
			void tick().then(() =>
				document.getElementById('fleet-remote')?.scrollIntoView?.({ block: 'start' })
			);
	});
	const tab = $derived<FleetTab>(
		chosen ?? (asked !== 'remote' ? asked : null) ?? (inFleet ? 'events' : 'gateway')
	);
	const TABS: [FleetTab, string][] = [
		['events', 'Ship events'],
		['share', 'Sharing'],
		['gateway', 'Gateway & fleets']
	];

	function show(t: FleetTab) {
		chosen = t;
		// On a narrow screen the rail sits below the crew: bring it into view.
		if (window.matchMedia?.('(max-width: 1023px)').matches)
			document.getElementById('fleet-rail')?.scrollIntoView?.({ block: 'start' });
	}

	type Tone = 'ok' | 'need' | 'trouble' | 'idle';
	type Chip = { tab: FleetTab; id: string; tone: Tone | null; value: string; hint: string };
	const connection = $derived<Chip>({
		tab: 'gateway',
		id: 'connection',
		...(noGateway
			? { tone: 'idle', value: 'No gateway', hint: 'choose one to begin' }
			: !connected && pasting
				? { tone: 'need', value: 'Waiting for key', hint: 'paste it to connect' }
				: !connected
					? { tone: 'idle', value: 'Not connected', hint: `through ${gatewayName}` }
					: view.state === 'refused'
						? { tone: 'trouble', value: gatewayName, hint: 'no longer lets this Mac in' }
						: view.state === 'unknown'
							? { tone: 'need', value: gatewayName, hint: 'asking the gateway…' }
							: {
									tone: 'ok',
									value: gatewayName,
									hint: view.ship?.pairedAt
										? `connected ${ago(view.ship.pairedAt, now)}`
										: 'connected'
								})
	});
	const chips = $derived<Chip[]>(
		connected
			? [
					connection,
					{
						tab: 'share',
						id: 'share',
						...(!share
							? { tone: null, value: 'Sharing', hint: '…' }
							: share.settings.on
								? {
										tone: 'ok',
										value: 'Sharing',
										hint: `${shared} of ${SHARE_GROUPS.length} kinds of work`
									}
								: { tone: 'idle', value: 'Not sharing', hint: 'your fleets hear nothing' })
					},
					{
						tab: 'gateway',
						id: 'fleets',
						tone: null,
						...(fleet
							? { value: fleet.name, hint: `you’re ${memberRole(fleet.role)}` }
							: teamFleets.length
								? { value: 'No fleet selected', hint: 'pick one in the header' }
								: { value: 'No fleets yet', hint: 'create one or join one' })
					}
				]
			: [connection]
	);
	const DOT: Record<Tone, string> = {
		ok: 'bg-success',
		need: 'animate-pulse bg-gold',
		trouble: 'bg-danger',
		idle: 'bg-muted-foreground'
	};
	const CHIP: Record<Tone, string> = {
		ok: 'border-success/35 bg-success/10',
		need: 'border-gold/55 bg-gold/8',
		trouble: 'border-danger/40 bg-danger/8',
		idle: ''
	};

	// The chart: the link to the gateway, the fleets and what this ship shares.
	const chartLink = $derived<{ tone: 'ok' | 'need' | 'trouble'; label: string }>(
		view.state === 'refused'
			? { tone: 'trouble', label: 'refused' }
			: view.state === 'unknown'
				? { tone: 'need', label: 'asking the gateway…' }
				: {
						tone: 'ok',
						label: view.ship?.pairedAt ? `connected · ${ago(view.ship.pairedAt, now)}` : 'connected'
					}
	);
	// The fleet selected, alone: the chart never shows another's crew.
	const chartFleets = $derived.by(() => {
		if (!fleet)
			return teamFleets.length
				? [{ slug: '', name: 'No fleet selected', sub: 'pick one in the header' }]
				: [];
		const others = crew.filter((m) => !m.you && m.ships.length);
		return [
			{
				slug: fleet.slug,
				name: fleet.name,
				sub: `${memberRole(fleet.role)} · ${others.filter((m) => m.online).length} of ${others.length} online`
			}
		];
	});
	const chartSharing = $derived(
		share
			? {
					on: share.settings.on,
					label: share.settings.on ? `sharing · ${shared} of ${SHARE_GROUPS.length}` : 'not sharing'
				}
			: null
	);

	async function otherGateway() {
		await tick();
		document.getElementById('fleet-gateway-card')?.scrollIntoView?.({ block: 'start' });
	}
</script>

<div class="flex flex-wrap items-end justify-between gap-3">
	<div class="min-w-0">
		<p class="mono-label">Fleet</p>
		<h1 class="mt-3 text-[2.5rem] leading-[1.05] text-balance" data-testid="fleet-title">
			{#if connected}Your <em class="text-gold">fleet</em>{:else}Beyond this <em class="text-gold"
					>computer</em
				>{/if}
		</h1>
		<p class="mt-1.5 max-w-prose text-muted-foreground">
			{#if connected}{machine} is connected through {gatewayName}{teamFleets.length
					? ` · in ${teamFleets.length} ${teamFleets.length === 1 ? 'fleet' : 'fleets'}`
					: ''}.
			{:else if noGateway}Choose the gateway this Mac connects through: it carries remote control,
				your fleets and your crew.
			{:else if pasting}Paste the pairing key {gatewayName} gave you.
			{:else}Connect this Mac to {gatewayName} to reach it from anywhere, join fleets and see your crew.{/if}
		</p>
	</div>
	<span
		class="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[0.8rem] {connected
			? 'border-success/35 bg-success/10 text-success'
			: stage === 'waiting'
				? 'border-gold/55 bg-gold/8 text-gold'
				: 'text-muted-foreground'}"
		data-testid="fleet-connection"
		data-state={stage}
		><span
			class="size-2 rounded-full {connected
				? 'animate-pulse bg-success'
				: stage === 'waiting'
					? 'animate-pulse bg-gold'
					: 'bg-muted-foreground'}"
			aria-hidden="true"
		></span>{connected
			? 'Connected to the Gateway'
			: noGateway
				? 'No gateway set'
				: pasting
					? 'Waiting for your key'
					: 'Not connected to the Gateway'}</span
	>
</div>

{#if view.state === 'refused' || view.state === 'no-fleets'}
	<p class="mt-3 text-sm text-muted-foreground" data-testid="fleet-state-note">
		{view.state === 'refused'
			? 'The Gateway no longer knows this computer. Disconnect, then connect again.'
			: 'This Gateway has no fleets.'}
	</p>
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

<div
	class="mt-5 grid items-stretch gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
	data-testid="fleet-instruments"
>
	<section
		class="instrument flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card"
		aria-labelledby="fleet-chart-title"
	>
		<div class="flex flex-wrap items-center gap-3 px-5 pt-4">
			<h2 class="font-title text-[1.6rem] leading-none" id="fleet-chart-title">
				Fleet <em class="text-gold">chart</em>
			</h2>
			<span class="flex-1"></span>
			{#if inFleet}
				<button
					type="button"
					class="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs {live
						? 'border-success/35 bg-success/10 text-success'
						: 'text-muted-foreground'}"
					title={live ? 'Pause the live events' : 'Resume the live events'}
					aria-pressed={live}
					onclick={() => (live = !live)}
					data-testid="chart-live"
					><span
						class="size-1.5 rounded-full {live
							? 'animate-pulse bg-success'
							: 'bg-muted-foreground'}"
						aria-hidden="true"
					></span>{live ? 'Live' : 'Paused'}</button
				>
			{/if}
		</div>
		<div class="flex flex-wrap gap-1.5 px-5 pt-2.5" data-testid="fleet-band">
			{#each chips as c (c.id)}
				{#if connected}
					<button
						type="button"
						class="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs hover:border-gold/50 {c.tone
							? CHIP[c.tone]
							: ''} {tab === c.tab ? 'ring-1 ring-gold/40' : ''}"
						aria-controls="fleet-rail"
						onclick={() => show(c.tab)}
						data-testid="band-{c.id}">{@render chip(c)}</button
					>
				{:else}
					<span
						class="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs {c.tone
							? CHIP[c.tone]
							: ''}"
						data-testid="band-{c.id}">{@render chip(c)}</span
					>
				{/if}
			{/each}
		</div>
		<div class="flex flex-1 items-center px-3 pt-2 pb-1">
			<FleetChart
				{machine}
				gateway={noGateway ? null : gatewayName}
				host={host(view.gateway)}
				{stage}
				link={chartLink}
				fleets={chartFleets}
				showing={inFleet ? (fleet?.slug ?? null) : null}
				{crew}
				sharing={chartSharing}
				{flash}
				bind:hover
				onopen={(id) => (open = id)}
			/>
		</div>
		{#if connected}
			<div
				class="flex flex-wrap gap-x-4 gap-y-1.5 px-5 pb-3.5 text-[0.7rem] text-muted-foreground"
				data-testid="chart-legend"
			>
				<span class="inline-flex items-center gap-1.5"
					><i class="w-5 border-t-2 border-success/70"></i>connected</span
				>
				<span class="inline-flex items-center gap-1.5"
					><i class="w-5 border-t-2 border-dashed border-muted-foreground/60"></i>offline or not
					connected</span
				>
				<span class="inline-flex items-center gap-1.5"
					><i class="size-1.5 rounded-full bg-success"></i>online</span
				>
				<span class="inline-flex items-center gap-1.5"
					><i class="size-1.5 rounded-full bg-muted-foreground"></i>offline</span
				>
				<span class="inline-flex items-center gap-1.5 text-gold"
					><i class="size-2 rounded-full border border-gold"></i>task moving</span
				>
			</div>
			{#if joined.length}
				<div class="px-5 pb-5">
					<ConnectStep {view} {gatewayName} {busy} {onact} {joined} ondone={() => (joined = [])} />
				</div>
			{/if}
		{:else}
			<div class="px-5 pb-5">
				<ConnectStep
					{view}
					{gatewayName}
					{busy}
					{onact}
					bind:pasting
					onother={noGateway ? undefined : otherGateway}
				/>
			</div>
		{/if}
	</section>

	<section
		class="flex min-w-0 flex-col rounded-xl border bg-card"
		id="fleet-remote"
		aria-labelledby="fleet-remote-title"
		data-testid="fleet-remote"
	>
		<div class="flex flex-wrap items-center gap-3 px-5 pt-4">
			<h2 class="font-title text-[1.6rem] leading-none" id="fleet-remote-title">
				Remote <em class="text-gold">control</em>
			</h2>
		</div>
		<div class="px-5 pt-3.5 pb-5">
			{#if !connected}
				<section
					class="flex items-center gap-3 rounded-xl border border-dashed px-4 py-3"
					data-testid="remotes-ghost"
				>
					<span class="size-2.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true"
					></span>
					<span class="min-w-0">
						<b class="block text-[1.0625rem] font-medium text-foreground/80">Remote control</b>
						<span class="block text-xs text-muted-foreground"
							>available once this Mac is connected</span
						>
					</span>
				</section>
				<div class="mt-4">
					<RemoteMap gateway={noGateway ? 'Gateway' : gatewayName} {machine} on={false} ghost />
				</div>
				<div class="mt-5">
					{#if noGateway}
						{@render gives('What the gateway does', [
							[
								RadioTower,
								'Carries remote control',
								'It relays the connection this Mac opens to it; everything keeps running here.'
							],
							[
								Users,
								'Holds your fleets and crew',
								'The fleets you make or join, and the people in them, live on it.'
							],
							[Ship, 'Changeable here', 'Switch or add gateways later on this page.']
						])}
					{:else if pasting}
						{@render gives('What happens next', [
							[
								null,
								'Sign in',
								`With your passkey, in the ${gatewayName} window beside this page.`
							],
							[
								null,
								'Copy the pairing key',
								'A new one each time; it works once, for a few minutes.'
							],
							[
								null,
								'Paste it here',
								`This Mac connects at once, and ${gatewayName} lists it under your devices.`
							]
						])}
					{:else}
						{@render gives('What connecting gives this ship', [
							[
								AppWindow,
								'Remote control',
								'Reach and run this ship from any browser, signed by your passkey. Off until you start it.'
							],
							[
								Users,
								'Your crew',
								'The people in your fleets, their ships and what they’re working on, live.'
							],
							[
								Share2,
								'Sharing',
								'Your fleets see your tasks, PRs and previews by name and link. Never code or chat.'
							]
						])}
					{/if}
				</div>
			{:else}
				{#if remotesOff}<SwitchedOff feature={remotesOff} fleet={view.fleet?.name ?? null} />{/if}
				{#if remote && (!remotesOff || remoteOn)}
					<RemoteAccess view={remote} gateway={gatewayName} onview={(v) => (remoteSeen = v)} />
				{:else if !remote && relayGateway}
					<AlreadyRemote gateway={relayGateway} />
				{:else if !remote}
					<p class="text-sm text-muted-foreground">Remote control can’t be read here just now.</p>
				{/if}
			{/if}
		</div>
	</section>
</div>

{#if !connected}
	<div class="mt-8 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
		<div class="min-w-0">
			<h2 class="mb-3.5 font-title text-[1.75rem] leading-tight">
				Your <em class="text-gold">crew</em>
			</h2>
			{@render ghost(
				'With each ship on the chart above, once this Mac is connected and in a fleet.'
			)}
		</div>
		{#if !noGateway}
			<div class="min-w-0" id="fleet-gateway-card"><GatewayCard {view} {onchange} /></div>
		{/if}
	</div>
{:else if inFleet && fleet && people}
	<Members
		{fleet}
		{people}
		{machines}
		gateway={gatewayName}
		fleetyard={view.gateway}
		{now}
		{rail}
		bind:live
		bind:open
		bind:flash
		bind:hover
	/>
{:else}
	<div class="mt-8 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
		<div class="min-w-0">
			<h2 class="mb-3.5 font-title text-[1.75rem] leading-tight">
				Your <em class="text-gold">crew</em>
			</h2>
			{#if !teamFleets.length}
				<div
					class="mb-5 rounded-xl border border-dashed bg-card px-6 py-6 text-center"
					data-testid="fleet-fleets"
					data-empty="true"
				>
					<p class="font-title text-2xl">No fleets <em class="text-gold">yet</em></p>
					<p class="mx-auto mt-2 max-w-sm text-[0.8rem] text-muted-foreground">
						A fleet brings your team’s ships together. Create one, or join one you’ve been invited
						to. Your crew shows here once you’re in.
					</p>
					<div class="mt-4 flex flex-wrap justify-center gap-2.5">{@render createJoin(true)}</div>
				</div>
			{:else}
				<div
					class="mb-5 rounded-xl border border-dashed bg-card px-6 py-6 text-center"
					data-testid="fleet-none-selected"
				>
					<p class="font-title text-2xl">No fleet <em class="text-gold">selected</em></p>
					<p class="mx-auto mt-2 max-w-sm text-[0.8rem] text-muted-foreground">
						Pick one in the header’s <b class="font-medium text-foreground">Fleet</b> switcher: its crew
						shows here, and chat, people, alerts and mentions all use it.
					</p>
					<div class="mt-4 flex flex-wrap justify-center gap-2.5">{@render createJoin(false)}</div>
				</div>
			{/if}
			{@render ghost(
				'Once you’re in a fleet: its people, their ships and what they’re working on, live, each on the chart above.'
			)}
		</div>
		<div class="min-w-0 lg:sticky lg:top-3">{@render rail(null)}</div>
	</div>
{/if}

{#snippet chip(c: Chip)}
	{#if c.tone}<span class="size-1.5 shrink-0 rounded-full {DOT[c.tone]}" aria-hidden="true"
		></span>{/if}<span class="shrink-0 font-medium" data-band-value>{c.value}</span><span
		class="truncate text-muted-foreground">{c.hint}</span
	>
{/snippet}

{#snippet rail(events: Snippet | null)}
	<section
		class="rounded-xl border bg-card"
		id="fleet-rail"
		data-testid="fleet-rail"
		data-tab={tab}
	>
		<div class="flex border-b" role="tablist" aria-label="Fleet">
			{#each TABS as [t, label] (t)}
				<button
					type="button"
					role="tab"
					id="fleet-tab-{t}"
					class="-mb-px flex-1 border-b-2 px-1 pt-3 pb-2.5 text-[0.8rem] whitespace-nowrap {tab ===
					t
						? 'border-gold text-foreground'
						: 'border-transparent text-muted-foreground hover:text-foreground'}"
					aria-selected={tab === t}
					aria-controls="fleet-panel-{t}"
					onclick={() => (chosen = t)}
					data-testid="fleet-tab-{t}">{label}</button
				>
			{/each}
		</div>
		<div
			role="tabpanel"
			id="fleet-panel-events"
			data-testid="fleet-panel-events"
			aria-labelledby="fleet-tab-events"
			hidden={tab !== 'events'}
		>
			{#if events}{@render events()}{:else}
				<p class="flex items-center gap-2 px-4 py-3.5 text-[0.8rem] text-muted-foreground">
					<Lock class="size-3.5 shrink-0" aria-hidden="true" />Ship events show once you’re in a
					fleet.
				</p>
			{/if}
		</div>
		<div
			class="px-4 py-4"
			role="tabpanel"
			id="fleet-panel-share"
			data-testid="fleet-panel-share"
			aria-labelledby="fleet-tab-share"
			hidden={tab !== 'share'}
		>
			<ShareCard {now} onview={(v) => (share = v)} />
		</div>
		<div
			role="tabpanel"
			id="fleet-panel-gateway"
			data-testid="fleet-panel-gateway"
			aria-labelledby="fleet-tab-gateway"
			hidden={tab !== 'gateway'}
		>
			<div class="border-b px-4 py-4">
				<div class="mb-2.5 flex items-baseline justify-between gap-3">
					<h3 class="mono-label">Your fleets</h3>
					{#if teamFleets.length}<a
							class="text-[0.8rem] font-medium text-gold hover:underline"
							href="{view.gateway}/fleets"
							target="_blank"
							rel="noreferrer noopener">Manage on {gatewayName} ↗</a
						>{/if}
				</div>
				{#if teamFleets.length}
					<div class="rounded-xl border" data-testid="fleet-fleets">
						<ul class="m-0 list-none divide-y p-0">
							{#each teamFleets as f (f.id)}
								<li class="flex flex-wrap items-center gap-2.5 px-3.5 py-3" data-fleet={f.slug}>
									<span
										class="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
										aria-hidden="true">{f.name.slice(0, 1).toUpperCase()}</span
									>
									<span class="min-w-36 flex-1">
										<b class="block truncate font-semibold">{f.name}</b>
										<span class="block truncate text-[0.8rem] text-muted-foreground"
											>{memberRole(f.role)}{f.thisShip ? '' : ' · this Mac is not in it'}</span
										>
									</span>
									{#if fleet?.slug === f.slug}
										<span
											class="inline-flex items-center gap-1.5 rounded-full border border-success/35 bg-success/10 px-2.5 py-0.5 text-xs text-success"
											data-testid="fleet-selected"
											><span class="size-1.5 rounded-full bg-success" aria-hidden="true"
											></span>Selected</span
										>
									{/if}
								</li>
							{/each}
						</ul>
						<div class="flex flex-wrap gap-2 border-t px-3.5 py-3">{@render createJoin(false)}</div>
					</div>
				{:else}
					<p class="text-[0.8rem] text-muted-foreground">
						{connected ? 'No fleets yet.' : 'Connect this Mac first.'}
					</p>
				{/if}
				<p class="mt-2.5 text-[0.8rem] text-muted-foreground">
					Select one in the header’s Fleet switcher. Fleets are made, joined and managed on {gatewayName}.
				</p>
			</div>
			<div class="px-4 py-4">
				<GatewayCard {view} {onchange} />
				{@render thisComputer()}
			</div>
		</div>
	</section>
{/snippet}

{#snippet thisComputer()}
	<PanelDetails
		summary="This computer"
		hint={view.ship?.pairedAt ? `connected ${ago(view.ship.pairedAt, now)}` : null}
		icon={Monitor}
		testid="fleet-this-computer"
	>
		<dl
			class="grid gap-x-4 gap-y-2 text-[0.8rem] sm:grid-cols-[7rem_minmax(0,1fr)] [&_dd]:m-0 [&_dd]:min-w-0 [&_dt]:text-muted-foreground"
		>
			<dt>Name</dt>
			<dd>{machine}</dd>
			{#if view.ship?.fingerprint}<dt>Fingerprint</dt>
				<dd class="font-mono text-xs">{view.ship.fingerprint}</dd>{/if}
			<dt>Gateway</dt>
			<dd class="font-mono text-xs break-all">{view.gateway}</dd>
			<dt>Keys and devices</dt>
			<dd>
				<a
					class="text-gold hover:underline"
					href="{view.gateway}/account"
					target="_blank"
					rel="noreferrer noopener">On {gatewayName} ↗</a
				>
			</dd>
		</dl>
		<div
			class="mt-4 flex flex-wrap items-center gap-2 border-t pt-4"
			data-testid="fleet-disconnect"
		>
			{#if confirming}
				<span class="text-sm"
					>Disconnect this computer? Its key is deleted here, remote control stops and your fleets
					stop hearing from this ship.</span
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
				<span class="min-w-0 flex-1 text-[0.8rem] text-muted-foreground"
					>This computer’s key is deleted here and remote control stops.</span
				>
				<Button
					variant="outline"
					size="sm"
					class="border-danger/45 text-danger"
					disabled={busy !== null || !connected}
					onclick={() => (confirming = true)}
					data-testid="fleet-leave">Disconnect…</Button
				>
			{/if}
		</div>
	</PanelDetails>
{/snippet}

{#snippet createJoin(lead: boolean)}
	<Button
		size="sm"
		href="{view.gateway}/fleets/new"
		target="_blank"
		rel="noreferrer noopener"
		class={lead ? 'bg-gold font-semibold text-background hover:bg-gold/90' : ''}
		variant={lead ? 'default' : 'outline'}
		data-testid="fleet-create">+ Create a fleet ↗</Button
	>
	<Button
		size="sm"
		variant="outline"
		href="{view.gateway}/join"
		target="_blank"
		rel="noreferrer noopener"
		data-testid="fleet-join-fleet">Join a fleet ↗</Button
	>
{/snippet}

{#snippet ghost(line: string)}
	<div
		class="relative grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3.5 rounded-xl border-[1.5px] border-dashed p-5"
		data-testid="fleet-crew-placeholder"
	>
		{#each [0, 1, 2, 3] as i (i)}
			<i class="h-36 rounded-xl border border-dashed opacity-60" aria-hidden="true"></i>
		{/each}
		<span class="absolute inset-0 grid place-items-center px-4 text-center">
			<span class="rounded-xl bg-background px-5 py-3 text-[0.8rem] text-muted-foreground">
				<b class="block font-title text-2xl font-normal text-foreground/85">Your crew shows here</b
				>{line}
			</span>
		</span>
	</div>
{/snippet}

{#snippet gives(title: string, items: [typeof Ship | null, string, string][])}
	<h3 class="mono-label mb-2.5">{title}</h3>
	<ol class="m-0 grid list-none gap-2.5 p-0">
		{#each items as [Icon, head, line], i (head)}
			<li class="flex gap-3 rounded-xl border px-3.5 py-3">
				<span
					class="grid size-7.5 shrink-0 place-items-center rounded-full border text-xs text-muted-foreground"
					aria-hidden="true"
					>{#if Icon}<Icon class="size-3.5" />{:else}{i + 1}{/if}</span
				>
				<span class="min-w-0">
					<b class="block font-medium">{head}</b>
					<span class="text-[0.8rem] text-muted-foreground">{line}</span>
				</span>
			</li>
		{/each}
	</ol>
{/snippet}
