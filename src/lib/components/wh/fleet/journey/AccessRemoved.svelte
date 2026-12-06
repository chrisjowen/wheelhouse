<script lang="ts">
	import { ShieldOff } from '@lucide/svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { fleetsChange } from '$lib/client/fleets';
	import type { FleetEntry } from '$lib/fleets';
	import { Button } from '$lib/components/ui/button';

	/**
	 * This Mac is out of a fleet the captain is still in: they took it out, or an owner or
	 * admin did on Fleetyard. Its people and Firstmates still show, but the fleet no longer
	 * sees this Mac and its crews no longer reach the team's knowledge. Putting it back is
	 * the captain's own call, here.
	 */
	let { fleet, shipId }: { fleet: FleetEntry; shipId: string } = $props();

	let busy = $state(false);
	let error = $state('');

	async function putBack() {
		busy = true;
		error = '';
		const r = await fleetsChange(
			page.data.sessionToken as string,
			`/v1/fleets/${encodeURIComponent(fleet.slug)}/machines/${encodeURIComponent(shipId)}/connect`
		);
		busy = false;
		if (!r.ok) {
			error = r.message;
			return;
		}
		await invalidateAll();
	}
</script>

<section
	class="mt-6 rounded-lg border border-warning/50 bg-warning/8 px-5 py-4"
	role="status"
	aria-labelledby="fleet-removed-title"
	data-testid="fleet-access-removed"
>
	<h2 id="fleet-removed-title" class="flex items-center gap-2.5 font-medium">
		<ShieldOff class="size-4 text-warning" aria-hidden="true" />This Mac is out of {fleet.name}
	</h2>
	<p class="mt-1.5 max-w-prose text-sm">
		You’re still in the fleet, so its people and Firstmates show here. But the fleet no longer sees
		this Mac, and crews on it no longer reach {fleet.name}’s knowledge. It stays paired, and in your
		other fleets.
	</p>
	<div class="mt-3 flex flex-wrap items-center gap-2">
		<Button size="sm" disabled={busy} onclick={putBack} data-testid="fleet-put-back"
			>{busy ? 'Putting it back…' : 'Put this Mac back'}</Button
		>
		{#if fleet.manage}<a
				class="text-sm underline"
				href={fleet.manage}
				target="_blank"
				rel="noreferrer noopener">Fleetyard ↗</a
			>{/if}
	</div>
	{#if error}<p class="mt-2 text-sm text-danger" role="alert">{error}</p>{/if}
</section>
