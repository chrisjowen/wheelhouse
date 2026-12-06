<script lang="ts">
	import { Cloud, LoaderCircle } from '@lucide/svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { fleetsChange } from '$lib/client/fleets';
	import type { CloudMachine, CloudMachineChanged, FleetEntry } from '$lib/fleets';
	import { sinceText } from '$lib/fleetpanels';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import PanelPill from '../panels/PanelPill.svelte';

	/**
	 * One of the captain's cloud machines in a fleet: what it is, whether it runs, and its
	 * Ephemeral switch (on, it is deleted once it goes idle; off, it is stopped and kept),
	 * with Delete behind its name typed. Both are the captain's own, from this browser
	 * (POST /api/fleet/fleets, wheelhouse-cloud docs/protocol.md §6.14).
	 */
	let { fleet, machine, now }: { fleet: FleetEntry; machine: CloudMachine; now: number } = $props();

	// What it is now, as Fleetyard said, until the captain switches it here.
	let ephemeral = $derived(machine.ephemeral);
	let switching = $state(false);
	let error = $state('');
	let open = $state(false);
	let typed = $state('');
	let deleting = $state(false);
	let deleteError = $state('');

	const base = $derived(
		`/v1/fleets/${encodeURIComponent(fleet.slug)}/cloud/${encodeURIComponent(machine.id)}`
	);
	const gone = $derived(machine.state === 'deleting' || machine.state === 'deleted');
	const pill = $derived(
		gone
			? { tone: 'idle' as const, text: 'Deleting' }
			: machine.state === 'running'
				? { tone: 'ok' as const, text: machine.reachable ? 'Running' : 'Connecting' }
				: machine.state === 'failed'
					? { tone: 'trouble' as const, text: 'Failed' }
					: ['provisioning', 'starting'].includes(machine.state)
						? { tone: 'need' as const, text: 'Starting' }
						: { tone: 'idle' as const, text: machine.state === 'stopping' ? 'Stopping' : 'Stopped' }
	);
	const what = $derived(
		[
			machine.crew === 'second-mate' ? 'Second mate' : 'Firstmate',
			machine.size ? `${machine.size[0]?.toUpperCase()}${machine.size.slice(1)}` : null,
			machine.region || null,
			machine.createdAt
				? `made ${sinceText(new Date(machine.createdAt).toISOString(), now) ?? 'just now'}`
				: null
		]
			.filter(Boolean)
			.join(' · ')
	);

	async function setEphemeral(on: boolean) {
		switching = true;
		error = '';
		const r = await fleetsChange<CloudMachineChanged>(
			page.data.sessionToken as string,
			`${base}/ephemeral`,
			{ on }
		);
		switching = false;
		if (!r.ok) {
			ephemeral = !on;
			error = r.message;
			return;
		}
		ephemeral = r.value.machine.ephemeral;
		await invalidateAll();
	}

	async function remove() {
		deleting = true;
		deleteError = '';
		const r = await fleetsChange<CloudMachineChanged>(
			page.data.sessionToken as string,
			`${base}/delete`,
			{ confirm: typed.trim() }
		);
		deleting = false;
		if (!r.ok) {
			deleteError = r.message;
			return;
		}
		open = false;
		await invalidateAll();
	}
</script>

<article
	class={['rounded-lg border bg-card px-4 py-3.5', gone && 'opacity-60']}
	data-testid="fleet-cloud-machine"
	data-machine={machine.id}
>
	<div class="flex flex-wrap items-start gap-3">
		<span
			class="grid size-9 shrink-0 place-items-center rounded-md border border-hair bg-muted/40"
			aria-hidden="true"><Cloud class="size-4 text-muted-foreground" /></span
		>
		<div class="min-w-0 flex-1">
			<p class="truncate font-medium">{machine.name}</p>
			<p class="mt-0.5 text-xs text-muted-foreground">{what}</p>
		</div>
		<PanelPill tone={pill.tone} text={pill.text} />
	</div>
	{#if !gone}
		<div class="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
			<label class="flex cursor-pointer items-center gap-2.5 text-sm">
				<input
					type="checkbox"
					role="switch"
					class="peer sr-only"
					bind:checked={ephemeral}
					disabled={switching}
					onchange={() => setEphemeral(ephemeral)}
					data-testid="fleet-cloud-ephemeral"
				/>
				<span
					class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-muted-foreground/40 bg-muted-foreground/20 transition peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-60"
					aria-hidden="true"
					><span
						class="absolute left-0.5 size-3.5 rounded-full bg-background shadow transition-transform {ephemeral
							? 'translate-x-4'
							: ''}"
					></span></span
				>
				<span
					><span class="font-medium">Ephemeral</span>
					<span class="text-xs text-muted-foreground"
						>{ephemeral ? 'Deleted once idle' : 'Stopped when idle, its disk kept'}</span
					></span
				>
			</label>
			<Dialog.Root bind:open onOpenChange={() => ((typed = ''), (deleteError = ''))}>
				<Dialog.Trigger>
					{#snippet child({ props })}
						<Button {...props} size="sm" variant="outline" data-testid="fleet-cloud-delete"
							>Delete</Button
						>
					{/snippet}
				</Dialog.Trigger>
				<Dialog.Content class="sm:max-w-md">
					<Dialog.Header>
						<Dialog.Title class="font-display text-lg">Delete {machine.name}?</Dialog.Title>
						<Dialog.Description>
							Its machine and its disk go, with anything on it not pushed. This can’t be undone.
						</Dialog.Description>
					</Dialog.Header>
					<label class="grid gap-1.5 text-sm"
						><span>Type <span class="font-mono">{machine.name}</span> to delete it</span>
						<input
							class="h-9 rounded-md border bg-background px-3 font-mono"
							bind:value={typed}
							autocomplete="off"
							data-testid="fleet-cloud-delete-name"
						/></label
					>
					{#if deleteError}<p class="text-sm text-danger" role="alert">{deleteError}</p>{/if}
					<Dialog.Footer>
						<Dialog.Close>
							{#snippet child({ props })}<Button {...props} variant="ghost">Keep it</Button
								>{/snippet}
						</Dialog.Close>
						<Button
							variant="destructive"
							disabled={deleting || typed.trim().toLowerCase() !== machine.name.toLowerCase()}
							onclick={remove}
							data-testid="fleet-cloud-delete-confirm"
						>
							{#if deleting}<LoaderCircle class="animate-spin" />Deleting…{:else}Delete {machine.name}{/if}
						</Button>
					</Dialog.Footer>
				</Dialog.Content>
			</Dialog.Root>
		</div>
		{#if error}<p class="mt-2 text-sm text-danger" role="alert">{error}</p>{/if}
	{/if}
</article>
