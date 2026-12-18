<script lang="ts">
	import type { TvStep, TvTone } from '$lib/tv';

	/** A task's passage, every stage named, the current one in its tone. */
	let {
		steps,
		tone,
		busy = false,
		big = false,
		class: cls = ''
	}: { steps: TvStep[]; tone: TvTone; busy?: boolean; big?: boolean; class?: string } = $props();
</script>

<ol
	class="track tone-{tone} {cls}"
	class:big
	class:busy
	style="grid-template-columns: repeat({steps.length}, minmax(0, 1fr))"
>
	{#each steps as s, i (i)}
		<li
			class:done={s.state === 'done'}
			class:cur={s.state === 'current'}
			class:skipped={s.state === 'skipped'}
		>
			<i class="b"></i><span>{s.label}</span>
		</li>
	{/each}
</ol>
