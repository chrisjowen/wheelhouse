<script lang="ts" module>
	/** Where the rail's column choice (On deck or At sea) is kept in this browser. */
	export const COLUMN_KEY = 'wheelhouse-rail-column';
	export type Column = 'deck' | 'sea';

	/** The column as stored: At sea only when chosen, else On deck. */
	export function savedColumn(): Column {
		try {
			return localStorage.getItem(COLUMN_KEY) === 'sea' ? 'sea' : 'deck';
		} catch {
			return 'deck';
		}
	}
</script>

<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import Rail from '$lib/components/firstmate/Rail.svelte';
	import Sea from './Sea.svelte';
	import { calling, shipsOf } from '$lib/sea';

	/**
	 * The rail's column: On deck, or with At sea on (Settings → Experimental
	 * features), a toggle at its top between On deck and the fleet at sea
	 * (Sea.svelte), the choice remembered in this browser. Picking a ship calls
	 * `onPickShip` with its task ('firstmate' for the flagship).
	 */
	let {
		atSea,
		column = $bindable('deck'),
		ship = null,
		onPickShip,
		tall = false,
		...rail
	}: ComponentProps<typeof Rail> & {
		atSea: boolean;
		column?: Column;
		/** The task whose stream the chat shows, if any. */
		ship?: string | null;
		onPickShip: (id: string) => void;
		/** A narrow screen's tall sea. */
		tall?: boolean;
	} = $props();

	const ships = $derived(shipsOf(rail.tasks));
	const wanting = $derived(calling(ships).length);
	const showSea = $derived(atSea && column === 'sea');

	function pick(next: Column) {
		column = next;
		try {
			localStorage.setItem(COLUMN_KEY, next);
		} catch {
			// storage unavailable: the choice lasts for this page only
		}
	}
</script>

<div class="flex h-full min-h-0 flex-col">
	{#if atSea}
		<div class="column-toggle" role="group" aria-label="The column shows">
			<button aria-pressed={!showSea} onclick={() => pick('deck')} data-column="deck"
				>On deck</button
			>
			<button aria-pressed={showSea} onclick={() => pick('sea')} data-column="sea"
				>At sea{#if wanting}<span class="column-count" aria-label="{wanting} want you"
						>{wanting}</span
					>{/if}</button
			>
		</div>
	{/if}
	<div class="min-h-0 flex-1">
		{#if showSea}
			<Sea {ships} selected={ship ?? 'firstmate'} onPick={onPickShip} {tall} />
		{:else}
			<Rail {...rail} />
		{/if}
	</div>
</div>

<style>
	.column-toggle {
		display: flex;
		flex: none;
		gap: 2px;
		margin: 8px 12px 0;
		padding: 2px;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--card);
	}
	.column-toggle button {
		display: inline-flex;
		flex: 1;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 5px 10px;
		border-radius: 8px;
		font-size: 13px;
		color: var(--muted-foreground);
		cursor: pointer;
	}
	.column-toggle button[aria-pressed='true'] {
		background: var(--foreground);
		color: var(--background);
	}
	.column-count {
		min-width: 18px;
		padding: 0 5px;
		border-radius: 99px;
		background: var(--sea);
		color: var(--on-accent);
		font: 600 10.5px/18px var(--font-mono);
		text-align: center;
	}
</style>
