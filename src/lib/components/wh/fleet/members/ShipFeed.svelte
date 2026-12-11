<script lang="ts">
	import {
		ArrowDownToLine,
		CirclePlus,
		ListChecks,
		Power,
		PowerOff,
		UserMinus
	} from '@lucide/svelte';
	import { ago } from '$lib/format';
	import { eventWho, type ShipEvent } from '$lib/fleetmembers';

	/** "From their ships": what members' ships did, newest first, with how long ago. */
	let {
		events,
		now,
		empty,
		fresh = new Set()
	}: {
		events: ShipEvent[];
		now: number;
		empty: string;
		/** Events that just arrived, which slide in. */
		fresh?: Set<string>;
	} = $props();

	const ICON = {
		joined: CirclePlus,
		'ship-joined': CirclePlus,
		'ship-left': UserMinus,
		left: UserMinus,
		online: Power,
		offline: PowerOff,
		tasks: ListChecks,
		updated: ArrowDownToLine
	} as const;
	const TONE: Record<ShipEvent['kind'], string> = {
		joined: 'text-gold',
		'ship-joined': 'text-gold',
		'ship-left': 'text-muted-foreground',
		left: 'text-muted-foreground',
		online: 'text-success',
		offline: 'text-muted-foreground',
		tasks: 'text-gold',
		updated: 'text-sea'
	};
</script>

{#if events.length}
	<ul class="m-0 list-none divide-y p-0" data-testid="ship-feed">
		{#each events as e (e.id)}
			{@const Icon = ICON[e.kind]}
			<li
				class="flex items-start gap-3 py-2.5 {fresh.has(e.id)
					? 'animate-in duration-500 fade-in-0 slide-in-from-top-2'
					: ''}"
				data-kind={e.kind}
			>
				<span
					class="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border {TONE[e.kind]}"
					aria-hidden="true"><Icon class="size-3.5" /></span
				>
				<span class="min-w-0 flex-1 text-[0.85rem]">
					<b class="font-medium">{eventWho(e)}</b>
					{#if e.ship}<span class="font-mono text-[0.8rem]">{e.ship}</span>{/if}
					{e.says}
					<span class="block text-xs text-muted-foreground">{ago(e.at, now)}</span>
				</span>
			</li>
		{/each}
	</ul>
{:else}
	<p class="py-2 text-sm text-muted-foreground">{empty}</p>
{/if}
