<script lang="ts">
	import { DEFAULT_GATEWAY } from '$lib/cloud';
	import { GATEWAY_SELF_HOST, pairingKeyPage, type FleetView, type JoinedFleet } from '$lib/fleet';
	import { Button } from '$lib/components/ui/button';

	/**
	 * Fleet's one step before this Mac is connected: with no gateway set, choose one (Fleetyard,
	 * or one of your own); not connected, Connect, which opens the gateway's page where the
	 * captain signs in with their passkey and copies a one-time pairing key; then the key, pasted
	 * here, connects this Mac. A key from a fleet invite's welcome page joins that fleet too: once
	 * it has, the step says so, with the way to the fleet.
	 */
	let {
		view,
		gatewayName,
		busy,
		onact,
		pasting = $bindable(false),
		onother,
		joined = [],
		ondone
	}: {
		view: FleetView;
		gatewayName: string;
		busy: string | null;
		onact: (action: string, extra?: Record<string, unknown>) => Promise<boolean>;
		/** Connect was pressed: the gateway's key page is open and a pasted key is awaited. */
		pasting?: boolean;
		/** Use another gateway: where the gateways are managed. */
		onother?: () => void;
		/** The fleets the pairing key just joined: the step is done, and says where they are. */
		joined?: JoinedFleet[];
		/** The captain went on to the fleet they joined. */
		ondone?: () => void;
	} = $props();

	const joinedNames = $derived(
		joined.length > 1
			? `${joined
					.slice(0, -1)
					.map((f) => f.name)
					.join(', ')} and ${joined.at(-1)!.name}`
			: (joined[0]?.name ?? '')
	);

	const noGateway = $derived(view.gatewaySet === false);
	let pairingKey = $state('');
	let ownName = $state('');
	let ownAddress = $state('');
	const host = (url: string) => URL.parse(url)?.host ?? url;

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

<section
	class="flex min-w-0 flex-col gap-3 rounded-xl border border-gold/55 bg-gradient-to-r from-gold/12 to-gold/4 p-5 sm:p-6"
	data-testid="fleet-step"
>
	{#if joined.length}
		<span class="mono-label text-gold">Done</span>
		<p class="font-title text-[1.75rem] leading-tight" data-testid="fleet-joined">
			You’re in <em class="text-gold">{joinedNames}</em>.
		</p>
		<p class="text-sm text-muted-foreground">
			Your first mate is connected. Your crew and their ships show on the fleet’s page.
		</p>
		<div class="flex flex-wrap gap-2.5">
			<Button
				href="/fleet?fleet={encodeURIComponent(joined[0].slug)}"
				class="bg-gold px-5 font-semibold text-background hover:bg-gold/90"
				onclick={() => ondone?.()}
				data-testid="fleet-joined-open">Open Fleet</Button
			>
		</div>
	{:else if noGateway}
		<span class="mono-label text-gold">First step</span>
		<p class="font-title text-[1.75rem] leading-tight">
			Choose a <em class="text-gold">gateway</em>
		</p>
		<p class="text-sm text-muted-foreground">
			Fleetyard is the gateway most people use. You can also use one you host yourself, or one on
			this computer for testing.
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
			It works once, for a few minutes. A key from a fleet invite’s welcome page joins you to that
			fleet too. Never give it to anyone: whoever has it can connect a computer as you.
		</p>
		<div class="flex flex-wrap gap-2.5">
			<Button variant="outline" size="sm" onclick={openKeyPage}>↗ Open {gatewayName} again</Button>
			<Button variant="ghost" size="sm" onclick={() => (pasting = false)}>Cancel</Button>
		</div>
	{:else}
		<span class="mono-label text-gold">One step</span>
		<p class="font-title text-[1.75rem] leading-tight">
			Connect this Mac to <em class="text-gold">{gatewayName}</em>
		</p>
		<p class="text-sm text-muted-foreground">
			{gatewayName} opens in a small window: sign in with your passkey, copy the pairing key it gives
			you, and paste it here.
		</p>
		<div class="flex flex-wrap gap-2.5">
			<Button
				size="lg"
				class="bg-gold px-5 font-semibold text-background hover:bg-gold/90"
				disabled={busy !== null}
				onclick={connect}
				data-testid="fleet-join">Connect…</Button
			>
			{#if onother}<Button
					variant="outline"
					size="lg"
					onclick={onother}
					data-testid="fleet-other-gateway">Use another gateway</Button
				>{/if}
		</div>
		<p class="text-xs text-muted-foreground">
			Through <b class="font-medium text-foreground">{gatewayName}</b> · {host(view.gateway)}.
			Remote control stays off until you start it.
		</p>
	{/if}
</section>
