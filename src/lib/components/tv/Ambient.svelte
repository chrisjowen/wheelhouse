<script lang="ts">
	import { hhmm, type TvState } from '$lib/tv';
	import Track from './Track.svelte';

	/**
	 * The idle screen: a large clock, Firstmate on watch, what waits on the captain,
	 * the work under way and a rotating line of the latest events. The whole picture
	 * drifts slowly against burn-in; any key wakes the Bridge.
	 */
	let { view, now }: { view: TvState; now: number } = $props();

	const waiting = $derived(view.decisions.filter((d) => !d.sent));
	const under = $derived(view.tasks.filter((t) => t.row === 'under').slice(0, 4));
	const latest = $derived(
		[
			...view.fleet.events.slice(0, 4).map((e) => ({ at: e.at, text: e.text })),
			...view.tasks
				.filter((t) => t.row === 'landed' && t.at)
				.slice(0, 3)
				.map((t) => ({ at: Date.parse(t.at!), text: `Landed “${t.title}” in ${t.project}` }))
		].sort((a, b) => b.at - a.at)
	);
	let tick = $state(0);
	let shown = $state(true);
	$effect(() => {
		const id = setInterval(() => {
			shown = false;
			setTimeout(() => {
				tick++;
				shown = true;
			}, 600);
		}, 6000);
		return () => clearInterval(id);
	});
	const line = $derived(latest.length ? latest[tick % latest.length] : null);
	const date = $derived(
		new Date(now).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
	);
</script>

<div class="drift">
	<div class="clock">{hhmm(now)}</div>
	<div class="date">{date}</div>
	<div class="watch">
		<span class="dot"></span>{view.onWatch ? 'Firstmate on watch' : 'Firstmate can’t be reached'}
	</div>
	<div class="wake">Any button wakes the bridge</div>
	<div class="tiles">
		<div class="need" class:none={!waiting.length}>
			<div class="n">{waiting.length}</div>
			<div class="l">
				{waiting.length ? `wait${waiting.length === 1 ? 's' : ''} on you` : 'Nothing waits on you'}
			</div>
			<div class="s">
				{#each waiting.slice(0, 3) as d (d.id)}<div>
						{d.phone ? `${d.title} (on your phone)` : d.title}
					</div>{/each}
			</div>
		</div>
		<div class="way">
			{#each under as t (t.id)}
				<div class="r">
					<div class="t">{t.title}<small>{t.project}</small></div>
					<Track steps={t.steps} tone={t.tone} busy={t.busy} />
				</div>
			{/each}
		</div>
	</div>
	{#if line}
		<div class="ticker">
			<span class="k">Latest</span><span class="x" style="opacity: {shown ? 1 : 0}"
				>{hhmm(line.at)} · {line.text}</span
			>
		</div>
	{/if}
</div>
