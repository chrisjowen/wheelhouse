<script lang="ts">
	import { Monitor, RadioTower, Ship, Users } from '@lucide/svelte';
	import type { CloudView } from '$lib/cloud';
	import { DEFAULT_GATEWAY } from '$lib/cloud';
	import { GATEWAY_SELF_HOST, pairingKeyPage, type FleetView } from '$lib/fleet';
	import type { FleetsView } from '$lib/fleets';
	import { ago } from '$lib/format';
	import { Button } from '$lib/components/ui/button';
	import PanelDetails from '../panels/PanelDetails.svelte';
	import GatewayCard from './GatewayCard.svelte';
	import MembershipMap from './MembershipMap.svelte';
	import ShareCard from './ShareCard.svelte';

	/**
	 * Fleet → Membership: where this Mac connects and the fleets it is in. With no gateway set,
	 * choose one (Fleetyard, or one of your own); not connected, Connect, which opens the
	 * gateway's page where the captain signs in with their passkey and copies a one-time
	 * pairing key, and then the key pasted here connects this Mac; connected, a green light,
	 * the fleets it is in (never a fleet of one's own), with Create and Join on the gateway, or
	 * No fleets yet. The Gateway card, the one place gateways are managed, sits beside it, and
	 * This computer, with Disconnect, folds away. Only on this machine, never through the
	 * gateway.
	 */
	let {
		view,
		fleets,
		remote,
		busy,
		error,
		note,
		now,
		onact,
		onchange
	}: {
		view: FleetView;
		fleets: FleetsView;
		remote: CloudView | null;
		busy: string | null;
		error: string;
		note: string;
		now: number;
		onact: (action: string, extra?: Record<string, unknown>) => Promise<boolean>;
		onchange: (view: FleetView) => void;
	} = $props();

	const connected = $derived(view.state !== 'not-joined');
	const noGateway = $derived(!connected && view.gatewaySet === false);
	/** Connect was pressed: the gateway's key page is open and a pasted key is awaited. */
	let pasting = $state(false);
	let pairingKey = $state('');
	let confirming = $state(false);
	let ownName = $state('');
	let ownAddress = $state('');

	const current = $derived(view.gateways.find((g) => g.active) ?? null);
	const host = (url: string) => URL.parse(url)?.host ?? url;
	const gatewayName = $derived(current?.name ?? host(view.gateway));
	const machine = $derived(view.ship?.name ?? 'This computer');
	const teamFleets = $derived((fleets.list?.fleets ?? []).filter((f) => f.kind === 'company'));
	const remoteOn = $derived(!!remote && remote.enabled && remote.started && !!remote.device);
	const stage = $derived(
		connected ? 'connected' : noGateway ? 'no-gateway' : pasting ? 'waiting' : 'not-connected'
	);
	const ROLES: Record<string, string> = {
		owner: 'Owner',
		admin: 'Admin',
		billing: 'Billing',
		member: 'Member'
	};
	const roleOf = (r: string) => ROLES[r] ?? r;

	const APPROVE = 'fleetyard-approve';
	const POPUP = 'popup,width=520,height=760';

	/** The gateway's pairing-key page, in a small window of its own beside this page. */
	function openKeyPage() {
		const uri = pairingKeyPage(view.gateway);
		const w = window.open(uri, APPROVE, POPUP);
		if (!w) window.open(uri, '_blank', 'noopener');
	}

	function connect() {
		openKeyPage();
		pasting = true;
	}

	async function redeem() {
		if (await onact('redeem', { key: pairingKey })) {
			pasting = false;
			pairingKey = '';
		}
	}

	async function useOwn() {
		if (!(await onact('add', { name: ownName, gateway: ownAddress }))) return;
		const added = view.gateways.find((g) => host(g.gateway) === host(ownAddress.trim()));
		if (added) await onact('choose', { id: added.id });
	}
</script>

<div class="flex flex-wrap items-end justify-between gap-3">
	<div class="min-w-0">
		<p class="mono-label flex gap-2">
			<span>Fleet</span><span aria-hidden="true">›</span><span>Membership</span>
		</p>
		<h1 class="mt-3 text-[2.5rem] leading-[1.05] text-balance" data-testid="fleet-title">
			{#if connected}Your <em class="text-gold">fleets</em>{:else}Beyond this <em class="text-gold"
					>computer</em
				>{/if}
		</h1>
		<p class="mt-1.5 max-w-prose text-muted-foreground">
			{#if connected}{machine} is connected through {gatewayName}.
			{:else if noGateway}Choose the gateway this Mac connects through: it carries remote control
				and your fleets.
			{:else if pasting}Paste the pairing key {gatewayName} gave you.
			{:else}Connect this Mac to {gatewayName} to reach it from anywhere and to join fleets.{/if}
		</p>
	</div>
	<span
		class="inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[0.8rem] {connected
			? 'border-success/35 bg-success/10 text-success'
			: pasting && !noGateway
				? 'border-gold/55 bg-gold/8 text-gold'
				: 'text-muted-foreground'}"
		data-testid="fleet-connection"
		data-state={connected
			? 'connected'
			: noGateway
				? 'no-gateway'
				: pasting
					? 'waiting'
					: 'not-connected'}
		><span
			class="size-2 rounded-full {connected
				? 'bg-success'
				: pasting && !noGateway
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

{#if connected}
	<div class="mt-6 grid items-start gap-7 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
		<div class="min-w-0">
			<MembershipMap
				{machine}
				gateway={gatewayName}
				stage="connected"
				fleets={teamFleets.map((f) => ({
					name: f.name,
					sub: `${roleOf(f.role).toLowerCase()}${f.thisShip ? '' : ' · this Mac not in it'}`
				}))}
			/>
			<div class="mt-7 mb-3 flex items-baseline justify-between gap-3">
				<h2 class="text-[1.0625rem] font-medium">Your fleets</h2>
				{#if teamFleets.length}<a
						class="text-sm font-medium text-gold hover:underline"
						href="{view.gateway}/fleets"
						target="_blank"
						rel="noreferrer noopener">Manage on {gatewayName} ↗</a
					>{/if}
			</div>
			{#if teamFleets.length}
				<div class="rounded-xl border bg-card" data-testid="fleet-fleets">
					<ul class="m-0 list-none divide-y p-0">
						{#each teamFleets as f (f.id)}
							<li class="flex flex-wrap items-center gap-3.5 px-4 py-3.5" data-fleet={f.slug}>
								<span
									class="grid size-9.5 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
									aria-hidden="true">{f.name.slice(0, 1).toUpperCase()}</span
								>
								<span class="min-w-0 flex-1">
									<b class="block truncate font-semibold">{f.name}</b>
									<span class="block truncate text-[0.8rem] text-muted-foreground"
										>{roleOf(f.role)}{f.thisShip ? '' : ' · this Mac is not in it'}</span
									>
								</span>
								<span
									class="inline-flex items-center gap-1.5 rounded-full border border-success/35 bg-success/10 px-2.5 py-0.5 text-xs text-success"
									><span class="size-1.5 rounded-full bg-success" aria-hidden="true"></span>In</span
								>
								<a
									class="text-[0.8rem] font-medium text-gold hover:underline"
									href="/fleet/members?fleet={encodeURIComponent(f.slug)}"
									data-testid="fleet-members-link">Members →</a
								>
							</li>
						{/each}
					</ul>
					<div class="flex flex-wrap gap-2 border-t px-4 py-3">
						{@render createJoin(false)}
					</div>
				</div>
			{:else}
				<div
					class="rounded-xl border border-dashed bg-card px-6 py-6 text-center"
					data-testid="fleet-fleets"
					data-empty="true"
				>
					<p class="font-title text-2xl">No fleets <em class="text-gold">yet</em></p>
					<p class="mx-auto mt-2 max-w-sm text-[0.8rem] text-muted-foreground">
						A fleet brings your team’s ships together. Create one, or join one you’ve been invited
						to.
					</p>
					<div class="mt-4 flex flex-wrap justify-center gap-2.5">{@render createJoin(true)}</div>
				</div>
			{/if}
			<p class="mx-0.5 mt-3 text-[0.8rem] text-muted-foreground">
				Fleets are made, joined and managed on {gatewayName}.
			</p>
		</div>

		<div class="min-w-0">
			<div class="mb-3 flex items-baseline justify-between gap-3">
				<h2 class="text-[1.0625rem] font-medium">At a glance</h2>
				<span class="text-[0.8rem] text-muted-foreground">this Mac</span>
			</div>
			<div class="grid grid-cols-3 divide-x rounded-xl border bg-card" data-testid="fleet-glance">
				<div class="px-2 py-4 text-center">
					<span class="block font-title text-3xl leading-none">{teamFleets.length}</span>
					<span class="mt-1.5 block text-xs text-muted-foreground">Fleets</span>
				</div>
				<div class="px-2 py-4 text-center">
					<span class="block font-title text-3xl leading-none {remoteOn ? 'text-success' : ''}"
						>{remoteOn ? 'On' : 'Off'}</span
					>
					<span class="mt-1.5 block text-xs text-muted-foreground">Remote control</span>
				</div>
				<div class="px-2 py-4 text-center">
					<span class="block font-title text-3xl leading-none"
						>{view.ship?.pairedAt ? ago(view.ship.pairedAt, now).replace(' ago', '') : '—'}</span
					>
					<span class="mt-1.5 block text-xs text-muted-foreground">Connected</span>
				</div>
			</div>

			<div class="mt-7 mb-3 flex items-baseline justify-between gap-3">
				<h2 class="text-[1.0625rem] font-medium">Remote control</h2>
				<a class="text-sm font-medium text-gold hover:underline" href="/fleet/remotes">Manage →</a>
			</div>
			<a
				class="flex items-center gap-3.5 rounded-xl border bg-card px-4 py-3.5 hover:bg-muted/40"
				href="/fleet/remotes"
				data-testid="fleet-card-remotes"
			>
				<span
					class="size-2 shrink-0 rounded-full {remoteOn ? 'bg-success' : 'bg-muted-foreground'}"
					aria-hidden="true"
				></span>
				<span class="min-w-0 flex-1">
					<b class="font-medium">{remoteOn ? 'On' : 'Off'}</b>
					<span class="text-muted-foreground">· through {gatewayName}</span>
					<span class="block text-[0.8rem] text-muted-foreground"
						>{remoteOn
							? remote?.sessions.length
								? `Last session ${ago(
										[...remote.sessions].sort(
											(a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt)
										)[0].lastAt,
										now
									)}`
								: 'No sessions yet'
							: 'Start it to open this Mac from anywhere.'}</span
					>
				</span>
				<RadioTower class="size-4 text-muted-foreground" aria-hidden="true" />
			</a>

			<div class="mt-7"><GatewayCard {view} {onchange} /></div>
			<ShareCard {now} />

			<PanelDetails
				summary="This computer"
				hint={view.ship?.pairedAt ? `connected ${ago(view.ship.pairedAt, now)}` : null}
				icon={Monitor}
				testid="fleet-this-computer"
			>
				<dl
					class="grid gap-x-4 gap-y-2 text-[0.8rem] sm:grid-cols-[9rem_minmax(0,1fr)] [&_dd]:m-0 [&_dd]:min-w-0 [&_dt]:text-muted-foreground"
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
							>Disconnect this computer? Its key is deleted here and remote control stops.</span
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
							disabled={busy !== null}
							onclick={() => (confirming = true)}
							data-testid="fleet-leave">Disconnect…</Button
						>
					{/if}
				</div>
			</PanelDetails>
		</div>
	</div>
{:else}
	<div class="mt-6">
		<MembershipMap {machine} gateway={noGateway ? null : gatewayName} {stage} />
	</div>
	<div class="mt-6 grid items-start gap-7 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
		<section
			class="flex min-w-0 flex-col gap-3 rounded-xl border border-gold/55 bg-gradient-to-r from-gold/12 to-gold/4 p-5 sm:p-6"
			data-testid="fleet-step"
		>
			{#if noGateway}
				<span class="mono-label text-gold">First step</span>
				<p class="font-title text-[1.75rem] leading-tight">
					Choose a <em class="text-gold">gateway</em>
				</p>
				<p class="text-sm text-muted-foreground">
					Fleetyard is the gateway most people use. You can also use one you host yourself, or one
					on this computer for testing.
				</p>
				<div class="rounded-xl border bg-card">
					<ul class="m-0 list-none divide-y p-0">
						{#each view.gateways as g (g.id)}
							<li class="flex flex-wrap items-center gap-3 px-4 py-3" data-gateway={g.id}>
								<span class="min-w-0 flex-1">
									<b class="block truncate font-medium">{g.name}</b>
									<span class="block truncate text-[0.8rem] text-muted-foreground"
										>{host(g.gateway)}{g.gateway === DEFAULT_GATEWAY ? ' · recommended' : ''}</span
									>
								</span>
								<Button
									size="sm"
									class="bg-gold font-semibold text-background hover:bg-gold/90"
									disabled={busy !== null}
									onclick={() => onact('choose', { id: g.id })}
									data-testid="gateway-use">Use {g.name}</Button
								>
							</li>
						{/each}
					</ul>
					<form
						class="flex flex-wrap items-center gap-2 border-t px-4 py-3.5"
						onsubmit={(e) => {
							e.preventDefault();
							void useOwn();
						}}
						data-testid="gateway-own"
					>
						<span class="basis-full">
							<b class="block font-medium">Your own gateway</b>
							<span class="text-[0.8rem] text-muted-foreground"
								>An https:// address, or http:// on this computer for testing ·
								<a
									class="text-gold hover:underline"
									href={GATEWAY_SELF_HOST}
									target="_blank"
									rel="noreferrer noopener"
									data-testid="gateway-self-host">Set up your own gateway on GitHub ↗</a
								></span
							>
						</span>
						<input
							class="w-36 rounded-md border bg-background px-3 py-2 text-sm"
							maxlength="60"
							placeholder="Name"
							bind:value={ownName}
							aria-label="Gateway name"
						/>
						<input
							class="min-w-44 flex-1 rounded-md border bg-background px-3 py-2 text-sm"
							type="url"
							placeholder="https://gateway.example.com"
							bind:value={ownAddress}
							aria-label="Gateway URL"
						/>
						<Button size="sm" variant="outline" type="submit" disabled={busy !== null}
							>Add and use</Button
						>
					</form>
				</div>
			{:else if pasting}
				<span class="mono-label text-gold">One step</span>
				<p class="font-title text-[1.75rem] leading-tight">
					Paste your <em class="text-gold">pairing key</em>
				</p>
				<p class="text-sm text-muted-foreground">
					{gatewayName} opened in a small window. Sign in with your passkey, copy the pairing key it shows,
					and paste it here.
				</p>
				<form
					class="flex flex-wrap gap-2.5"
					onsubmit={(e) => {
						e.preventDefault();
						void redeem();
					}}
				>
					<input
						class="min-w-56 flex-1 rounded-md border border-gold/55 bg-background px-3 py-2.5 font-mono text-[0.95rem] tracking-wide"
						placeholder="Pairing key"
						autocomplete="off"
						spellcheck="false"
						bind:value={pairingKey}
						aria-label="Pairing key"
						data-testid="fleet-pairing-key"
					/>
					<Button
						type="submit"
						class="bg-gold px-5 font-semibold text-background hover:bg-gold/90"
						disabled={busy !== null || !pairingKey.trim()}
						data-testid="fleet-redeem">{busy === 'redeem' ? 'Connecting…' : 'Connect'}</Button
					>
				</form>
				<p class="text-xs text-muted-foreground">
					It works once, for a few minutes. Never give it to anyone: whoever has it can connect a
					computer as you.
				</p>
				<div class="flex flex-wrap gap-2.5">
					<Button variant="outline" size="sm" onclick={openKeyPage}
						>↗ Open {gatewayName} again</Button
					>
					<Button variant="ghost" size="sm" onclick={() => (pasting = false)}>Cancel</Button>
				</div>
			{:else}
				<span class="mono-label text-gold">One step</span>
				<p class="font-title text-[1.75rem] leading-tight">
					Connect this <em class="text-gold">Mac</em>
				</p>
				<p class="text-sm text-muted-foreground">
					{gatewayName} opens in a small window: sign in with your passkey, copy the pairing key it gives
					you, and paste it here.
				</p>
				<div>
					<Button
						size="lg"
						class="bg-gold px-5 font-semibold text-background hover:bg-gold/90"
						disabled={busy !== null}
						onclick={connect}
						data-testid="fleet-join">⚓ Connect</Button
					>
				</div>
				<p class="text-xs text-muted-foreground">
					Through <b class="font-medium text-foreground">{gatewayName}</b> · {host(view.gateway)}.
					Remote control stays off until you start it.
				</p>
			{/if}
		</section>

		<div class="min-w-0">
			{#if noGateway}
				{@render gives('What the gateway does', [
					[
						RadioTower,
						'Carries remote control',
						'It relays the connection this Mac opens to it; everything keeps running here.'
					],
					[Users, 'Holds your fleets', 'The fleets you create or join live on it.'],
					[Ship, 'Changeable here', 'Switch or add gateways later on this page.']
				])}
			{:else if pasting}
				{@render gives('What happens next', [
					[null, 'Sign in', `With your passkey, in the ${gatewayName} window beside this page.`],
					[null, 'Copy the pairing key', 'A new one each time; it works once, for a few minutes.'],
					[
						null,
						'Paste it here',
						`This Mac connects at once, and ${gatewayName} lists it under your devices.`
					]
				])}
			{:else}
				{@render gives('What connecting gives this ship', [
					[
						RadioTower,
						'Remote control',
						'Your phone or another computer opens this Wheelhouse. Off until you start it.'
					],
					[Users, 'Fleets', 'Create one for your team, or join one you’re invited to.']
				])}
				<div class="mt-7"><GatewayCard {view} {onchange} /></div>
			{/if}
		</div>
	</div>
{/if}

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

{#snippet gives(title: string, items: [typeof Ship | null, string, string][])}
	<h2 class="mb-3 text-[1.0625rem] font-medium">{title}</h2>
	<ol class="m-0 list-none divide-y rounded-xl border bg-card p-0">
		{#each items as [Icon, head, line], i (head)}
			<li class="flex gap-3.5 px-4 py-3.5">
				<span class="mt-0.5 w-4.5 shrink-0 text-center text-muted-foreground" aria-hidden="true"
					>{#if Icon}<Icon class="size-4.5" />{:else}{i + 1}{/if}</span
				>
				<span class="min-w-0">
					<b class="block font-medium">{head}</b>
					<span class="text-[0.8rem] text-muted-foreground">{line}</span>
				</span>
			</li>
		{/each}
	</ol>
{/snippet}
