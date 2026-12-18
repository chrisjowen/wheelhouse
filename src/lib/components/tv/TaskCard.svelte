<script lang="ts">
	import { ago, type TvTask } from '$lib/tv';
	import Icon, { type IconName } from './Icon.svelte';
	import Track from './Track.svelte';

	/** A task's card on the Bridge: the bigger the row's urgency, the bigger the card. */
	let {
		task,
		size,
		now,
		onopen
	}: { task: TvTask; size: 'need' | 'way' | 'small'; now: number; onopen: () => void } = $props();

	const icon = $derived<IconName>(
		task.row === 'landed'
			? 'check'
			: task.row === 'queued'
				? 'clock'
				: task.tone === 'gold'
					? 'flag'
					: task.tone === 'danger'
						? 'alert'
						: task.tone === 'teal'
							? 'anchor'
							: task.busy
								? 'hammer'
								: 'compass'
	);
	const color = $derived(
		task.tone === 'gold'
			? 'var(--gold)'
			: task.tone === 'teal'
				? 'var(--teal)'
				: task.tone === 'danger'
					? 'var(--danger)'
					: task.tone === 'muted'
						? 'var(--muted)'
						: 'var(--working)'
	);
</script>

<button
	type="button"
	tabindex="-1"
	class="card {size}"
	class:danger={task.tone === 'danger'}
	data-f
	data-task={task.id}
	onclick={onopen}
>
	<div class="top">
		<Icon name={icon} style="color: {color}" />
		<span>{task.project}</span>
		<span class="age">{ago(task.at, now)}</span>
	</div>
	<h3>{task.title}</h3>
	<div class="status t-{task.tone === 'muted' ? 'muted' : task.tone}">{task.status}</div>
	{#if size !== 'small'}
		<Track steps={task.steps} tone={task.tone} busy={task.busy} />
	{/if}
</button>
