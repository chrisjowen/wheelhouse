<script lang="ts">
	import { ArrowUpRight } from '@lucide/svelte';
	import type { TvRow, TvState } from '$lib/tv';
	import TaskCard from './TaskCard.svelte';

	/**
	 * The Bridge, "On the water", as the TV's rows: Needs you, Under way, Landed today
	 * and Queued, each a row of cards that swipes sideways and snaps.
	 */
	let {
		view,
		now,
		full,
		onopen
	}: { view: TvState; now: number; full: string; onopen: (id: string) => void } = $props();

	const ROWS: { row: TvRow; label: string; size: 'need' | 'way' | 'small' }[] = [
		{ row: 'needs', label: 'Needs you', size: 'need' },
		{ row: 'under', label: 'Under way', size: 'way' },
		{ row: 'landed', label: 'Landed', size: 'small' },
		{ row: 'queued', label: 'Queued', size: 'small' }
	];
</script>

<section class="screen" aria-label="Bridge">
	<header class="hdr">
		<div class="bar">
			<span class="caps">The Bridge</span>
			<div class="end">
				<a class="pill icon" href={full} data-sveltekit-reload aria-label="Full Wheelhouse"
					><ArrowUpRight size={15} aria-hidden="true" /></a
				>
			</div>
		</div>
		<h1>On the <em>water</em></h1>
	</header>
	{#each ROWS as r (r.row)}
		{@const tasks = view.tasks.filter((t) => t.row === r.row)}
		{#if tasks.length}
			<div class="sec">
				<span class="caps">{r.label} <span class="n">{tasks.length}</span></span><span class="rule"
				></span>
			</div>
			<div class="strip">
				{#each tasks as t (t.id)}<TaskCard task={t} size={r.size} {now} {onopen} />{/each}
			</div>
		{/if}
	{/each}
	{#if !view.tasks.length}<p class="empty">Nothing on the water yet.</p>{/if}
</section>
