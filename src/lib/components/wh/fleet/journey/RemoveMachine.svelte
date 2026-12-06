<script lang="ts">
	import { LoaderCircle } from '@lucide/svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { fleetsChange } from '$lib/client/fleets';
	import type { FleetEntry, FleetMachine } from '$lib/fleets';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';

	/**
	 * Take a machine of the captain's own out of a fleet, after they say so: that fleet's
	 * grant ends (it no longer sees the machine, and crews on it no longer reach its
	 * knowledge), while the pairing, their place in the fleet and their other fleets stay.
	 * Putting one back needs no asking.
	 */
	let {
		fleet,
		machine,
		action,
		others = []
	}: {
		fleet: FleetEntry;
		machine: FleetMachine;
		action: 'remove' | 'connect';
		/** The other fleets it stays in. */
		others?: string[];
	} = $props();

	let open = $state(false);
	let busy = $state(false);
	let error = $state('');
	const name = $derived(machine.thisShip ? 'this Mac' : machine.name);

	async function change() {
		busy = true;
		error = '';
		const r = await fleetsChange(
			page.data.sessionToken as string,
			`/v1/fleets/${encodeURIComponent(fleet.slug)}/machines/${encodeURIComponent(machine.id)}/${action}`
		);
		busy = false;
		if (!r.ok) {
			error = r.message;
			return;
		}
		open = false;
		await invalidateAll();
	}
</script>

{#if action === 'connect'}
	<Button
		size="sm"
		variant="outline"
		disabled={busy}
		onclick={change}
		data-testid="fleet-machine-connect">{busy ? 'Putting it in…' : `Put in ${fleet.name}`}</Button
	>
	{#if error}<span class="text-sm text-danger" role="alert">{error}</span>{/if}
{:else}
	<Dialog.Root bind:open>
		<Dialog.Trigger>
			{#snippet child({ props })}
				<Button {...props} size="sm" variant="outline" data-testid="fleet-machine-remove"
					>Remove from fleet</Button
				>
			{/snippet}
		</Dialog.Trigger>
		<Dialog.Content class="sm:max-w-md">
			<Dialog.Header>
				<Dialog.Title class="font-display text-lg">Take {name} out of {fleet.name}?</Dialog.Title>
				<Dialog.Description>
					{fleet.name} stops seeing it, and crews on it stop reaching {fleet.name}’s knowledge.
				</Dialog.Description>
			</Dialog.Header>
			<ul class="grid gap-1.5 text-sm">
				<li>It stays paired, and you stay in {fleet.name}.</li>
				{#if others.length}<li>It stays in {others.join(', ')}.</li>{/if}
				<li>You can put it back here at any time.</li>
			</ul>
			{#if error}<p class="text-sm text-danger" role="alert">{error}</p>{/if}
			<Dialog.Footer>
				<Dialog.Close>
					{#snippet child({ props })}<Button {...props} variant="ghost">Keep it in</Button
						>{/snippet}
				</Dialog.Close>
				<Button disabled={busy} onclick={change} data-testid="fleet-machine-remove-confirm">
					{#if busy}<LoaderCircle class="animate-spin" />Taking it out…{:else}Remove from {fleet.name}{/if}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{/if}
