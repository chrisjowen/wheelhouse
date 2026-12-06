<script lang="ts">
	import { Cloud, Laptop } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import type { FleetMachine } from '$lib/fleets';
	import { sinceText } from '$lib/fleetpanels';
	import PanelPill from '../panels/PanelPill.svelte';

	/**
	 * One machine in a fleet, a computer and its Firstmate link as one: whose it is, whether
	 * it is on and how many tasks its Firstmate has moving. Never what it is doing: their
	 * terminals stay theirs. `chips` are the fleets it is in (this Mac's), `actions` what the
	 * captain may do to it (only their own).
	 */
	let {
		machine,
		now,
		chips = [],
		actions,
		dim = false
	}: {
		machine: FleetMachine;
		now: number;
		chips?: string[];
		actions?: Snippet;
		dim?: boolean;
	} = $props();

	const status = $derived(machine.status);
	const pill = $derived({
		tone: status.tone === 'off' ? ('idle' as const) : ('ok' as const),
		text: status.tasks
			? `${status.word} · ${status.tasks} ${status.tasks === 1 ? 'task' : 'tasks'}`
			: status.word
	});
	const seen = $derived(
		status.tone !== 'off'
			? 'connected now'
			: machine.lastSeenAt
				? `last seen ${sinceText(machine.lastSeenAt, now)}`
				: 'not connected yet'
	);
	const what = $derived(
		[
			machine.kind === 'hosted' ? 'Cloud machine' : 'Computer',
			machine.firstmateLink ? 'with Firstmate' : null,
			machine.agentVersion ? `Wheelhouse ${machine.agentVersion}` : null
		]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<article
	class={['rounded-lg border bg-card px-4 py-3.5', dim && 'border-dashed']}
	data-testid="fleet-machine"
	data-this-ship={machine.thisShip ? 'true' : undefined}
>
	<div class="flex flex-wrap items-start gap-3">
		<span
			class="grid size-9 shrink-0 place-items-center rounded-md border border-hair bg-muted/40"
			aria-hidden="true"
		>
			{#if machine.kind === 'hosted'}<Cloud class="size-4 text-muted-foreground" />{:else}<Laptop
					class="size-4 text-muted-foreground"
				/>{/if}
		</span>
		<div class="min-w-0 flex-1">
			<p class="flex flex-wrap items-center gap-x-2 font-medium">
				<span class="truncate">{machine.thisShip ? 'This Mac' : machine.name}</span>
				{#if machine.thisShip}<span class="text-xs font-normal text-muted-foreground"
						>{machine.name}</span
					>{/if}
			</p>
			<p class="mt-0.5 text-xs text-muted-foreground">
				{machine.yours ? 'Yours' : machine.owner.name} · {what} · {seen}
			</p>
			{#if chips.length}
				<ul class="mt-2 flex flex-wrap gap-1.5" aria-label="Fleets it is in">
					{#each chips as c (c)}
						<li
							class="rounded-full border border-hair bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
						>
							In {c}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
		<PanelPill tone={pill.tone} text={pill.text} />
	</div>
	{#if actions}<div class="mt-3 flex flex-wrap items-center gap-2">{@render actions()}</div>{/if}
</article>
