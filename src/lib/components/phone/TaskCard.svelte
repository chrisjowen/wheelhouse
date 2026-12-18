<script lang="ts">
	import { ago, type TvTask } from '$lib/tv';
	import Track from '$lib/components/tv/Track.svelte';

	/** A task on the Bridge: its project and age, its title, its passage and its flag. */
	let {
		task,
		size = 'way',
		now,
		onopen
	}: {
		task: TvTask;
		size?: 'need' | 'way' | 'small';
		now: number;
		onopen: (id: string) => void;
	} = $props();
</script>

<button type="button" class="card {size}" onclick={() => onopen(task.id)} data-task={task.id}>
	<span class="top">
		<span class="dot bg-{task.tone === 'muted' ? 'none' : task.tone}"></span>
		<span class="proj">{task.project}</span>
		<span class="age">{ago(task.at, now)}</span>
	</span>
	<h3>{task.title}</h3>
	{#if size !== 'small'}<Track steps={task.steps} tone={task.tone} busy={task.busy} />{/if}
	<span class="status t-{task.tone}">{task.status}</span>
</button>
