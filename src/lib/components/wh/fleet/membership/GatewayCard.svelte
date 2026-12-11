<script lang="ts">
	import { page } from '$app/state';
	import { fleetAction } from '$lib/client/fleet';
	import { GATEWAY_SELF_HOST, type FleetGatewayView, type FleetView } from '$lib/fleet';
	import { Button } from '$lib/components/ui/button';

	/**
	 * Fleet → Membership's Gateway card, the one place gateways are managed: the saved
	 * gateways with the one in use, Switch to another (after saying what happens), Remove one
	 * not in use, and Add your own. A link leads to setting a gateway up yourself.
	 */
	let {
		view,
		onchange
	}: {
		view: FleetView;
		onchange: (view: FleetView) => void;
	} = $props();

	let busy = $state<string | null>(null);
	let error = $state('');
	let note = $state('');
	let asking = $state<{ id: string; what: 'switch' | 'remove' } | null>(null);
	let adding = $state(false);
	let name = $state('');
	let address = $state('');

	const current = $derived(view.gateways.find((g) => g.active) ?? null);
	const connected = $derived(view.state !== 'not-joined');
	const host = (url: string) => URL.parse(url)?.host ?? url;

	async function act(action: string, extra: Record<string, unknown> = {}) {
		busy = action;
		error = '';
		note = '';
		const acted = await fleetAction(page.data.sessionToken as string, action, extra);
		if (acted.view) onchange(acted.view);
		error = acted.error;
		note = acted.note;
		if (acted.ok) {
			asking = null;
			if (action === 'add') {
				adding = false;
				name = '';
				address = '';
			}
		}
		busy = null;
	}

	function switchText(g: FleetGatewayView): string {
		const leaving =
			current && connected
				? `This Mac stops using ${current.name}: remote control through it stops, and its pairing is kept, so switching back needs no new approval. `
				: '';
		return `${leaving}${g.paired ? `It connects through ${g.name} at once.` : `Then connect it to ${g.name} with a pairing key from there.`}`;
	}
</script>

<section aria-labelledby="membership-gateway" data-testid="fleet-gateways">
	<div class="mb-3 flex items-baseline justify-between gap-3">
		<h2 id="membership-gateway" class="text-[1.0625rem] font-medium">Gateway</h2>
		<span class="text-[0.8rem] text-muted-foreground">where this Mac connects</span>
	</div>
	<div class="rounded-xl border bg-card">
		<ul class="m-0 list-none divide-y p-0" data-testid="gateway-list">
			{#each view.gateways as g (g.id)}
				<li data-gateway={g.id}>
					<div class="flex flex-wrap items-center gap-3 px-4 py-3">
						<span
							class="grid size-9 shrink-0 place-items-center rounded-full text-xs font-semibold {g.active
								? 'bg-success/10 text-success'
								: 'bg-muted text-muted-foreground'}"
							aria-hidden="true">{g.name.slice(0, 1).toUpperCase()}</span
						>
						<span class="min-w-0 flex-1">
							<b class="block truncate font-medium">{g.name}</b>
							<span class="block truncate text-[0.8rem] text-muted-foreground"
								>{host(g.gateway)}</span
							>
						</span>
						{#if g.active}
							<span
								class="inline-flex items-center gap-1.5 rounded-full border border-success/35 bg-success/10 px-2.5 py-0.5 text-xs text-success"
								><span class="size-1.5 rounded-full bg-success" aria-hidden="true"></span>In use</span
							>
						{:else}
							{#if g.paired}<span
									class="rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground"
									>Paired</span
								>{/if}
							<Button
								size="sm"
								variant="outline"
								disabled={busy !== null}
								onclick={() => (asking = { id: g.id, what: 'switch' })}
								data-testid="gateway-switch">Switch to</Button
							>
							<Button
								size="sm"
								variant="outline"
								disabled={busy !== null}
								onclick={() => (asking = { id: g.id, what: 'remove' })}
								data-testid="gateway-remove">Remove…</Button
							>
						{/if}
					</div>
					{#if asking?.id === g.id}
						<div
							class="flex flex-wrap items-center gap-2 border-t bg-gold/8 px-4 py-3 text-[0.8rem]"
							role="group"
							aria-label="Confirm"
						>
							<p class="basis-full text-muted-foreground">
								{#if asking.what === 'switch'}Switch to {g.name}? {switchText(g)}{:else}Remove {g.name}?
									{g.paired
										? 'This Mac’s pairing there is revoked and its key deleted here.'
										: 'Nothing else changes.'}{/if}
							</p>
							<Button
								size="sm"
								variant={asking.what === 'remove' ? 'destructive' : 'default'}
								disabled={busy !== null}
								onclick={() => act(asking!.what, { id: g.id })}
								data-testid="gateway-confirm"
								>{asking.what === 'switch' ? `Switch to ${g.name}` : 'Remove'}</Button
							>
							<Button
								size="sm"
								variant="ghost"
								disabled={busy !== null}
								onclick={() => (asking = null)}>Cancel</Button
							>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
		{#if adding}
			<form
				class="grid gap-2 border-t px-4 py-3.5 text-sm"
				onsubmit={(e) => {
					e.preventDefault();
					void act('add', { name, gateway: address });
				}}
				data-testid="gateway-form"
			>
				<input
					class="rounded-md border bg-background px-3 py-2"
					maxlength="60"
					placeholder="Name, such as Our gateway"
					bind:value={name}
					aria-label="Gateway name"
				/>
				<input
					class="rounded-md border bg-background px-3 py-2"
					type="url"
					placeholder="https://gateway.example.com"
					bind:value={address}
					aria-label="Gateway URL"
				/>
				<span class="text-xs text-muted-foreground"
					>HTTPS, or HTTP on this computer for testing.</span
				>
				<span class="flex flex-wrap gap-2">
					<Button size="sm" type="submit" disabled={busy !== null} data-testid="gateway-save"
						>Add</Button
					>
					<Button size="sm" variant="ghost" type="button" onclick={() => (adding = false)}
						>Cancel</Button
					>
				</span>
			</form>
		{:else}
			<div class="flex flex-wrap items-center gap-3 border-t px-4 py-3">
				<Button
					size="sm"
					variant="outline"
					disabled={busy !== null}
					onclick={() => (adding = true)}
					data-testid="gateway-add">+ Add gateway</Button
				>
				<a
					class="text-[0.8rem] text-muted-foreground underline hover:text-foreground"
					href={GATEWAY_SELF_HOST}
					target="_blank"
					rel="noreferrer noopener"
					data-testid="gateway-self-host">Set up your own gateway ↗</a
				>
			</div>
		{/if}
		{#if error}<p class="border-t px-4 py-3 text-sm text-danger" role="alert">{error}</p>{/if}
		{#if note}<p class="border-t px-4 py-3 text-sm text-muted-foreground" role="status">
				{note}
			</p>{/if}
	</div>
</section>
