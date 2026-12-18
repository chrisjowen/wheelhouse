<script lang="ts">
	import type { TvRow, TvState } from '$lib/tv';
	import TaskCard from './TaskCard.svelte';

	/** The Bridge: the task rail as Google TV-style rows, the most pressing first. */
	let { view, now, onopen }: { view: TvState; now: number; onopen: (id: string) => void } =
		$props();

	const ROWS: { row: TvRow; label: string; size: 'need' | 'way' | 'small' }[] = [
		{ row: 'needs', label: 'Needs you', size: 'need' },
		{ row: 'under', label: 'Under way', size: 'way' },
		{ row: 'landed', label: 'Landed today', size: 'small' },
		{ row: 'queued', label: 'Queued', size: 'small' }
	];
	const count = (row: TvRow) => view.tasks.filter((t) => t.row === row).length;
	const waiting = $derived(view.decisions.filter((d) => !d.sent).length);
</script>

<section class="screen">
	<div class="head">
		<h1>On the <em>water</em></h1>
		<p class="sub">
			{#if waiting}<b>{waiting} wait{waiting === 1 ? 's' : ''} on you</b>{:else}<span class="t-teal"
					>Nothing waits on you</span
				>{/if}
			· {count('under')} under way · {count('landed')} landed today
		</p>
	</div>
	<div class="rows" data-scroll="y" data-pad="120">
		{#each ROWS as r (r.row)}
			{@const tasks = view.tasks.filter((t) => t.row === r.row)}
			{#if tasks.length || r.row === 'needs' || r.row === 'under'}
				<div class="row">
					<div class="caps">
						{r.label} <span class="n">{tasks.length}</span><span class="rule"></span>
					</div>
					{#if tasks.length}
						<div class="strip" data-group="row-{r.row}" data-scroll="x" data-pad="96">
							{#each tasks as t (t.id)}
								<TaskCard task={t} size={r.size} {now} onopen={() => onopen(t.id)} />
							{/each}
						</div>
					{:else}
						<p class="empty">
							{r.row === 'needs' ? 'Nothing waits on you.' : 'Nothing under way right now.'}
						</p>
					{/if}
				</div>
			{/if}
		{/each}
	</div>
</section>
