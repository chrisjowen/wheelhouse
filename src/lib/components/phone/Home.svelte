<script lang="ts">
	import { ArrowUpRight, ChevronRight, KeyRound, SquareTerminal } from '@lucide/svelte';
	import { greeting, homeSummary, landedToday } from '$lib/phone';
	import { hhmm, type TvState } from '$lib/tv';
	import Track from '$lib/components/tv/Track.svelte';
	import KindIcon from './KindIcon.svelte';

	/**
	 * Home, what's happening: Firstmate's summary, what waits on the captain (each row
	 * opening its decision), what is under way with its passage, the latest from the
	 * fleet and Health, and what landed today. The TV's ambient screen, for a hand.
	 */
	let {
		view,
		now,
		full,
		ontask,
		ondecision,
		ondecisions,
		onterminal,
		onvault
	}: {
		view: TvState;
		now: number;
		full: string;
		ontask: (id: string) => void;
		ondecision: (id: string) => void;
		ondecisions: () => void;
		onterminal: () => void;
		onvault: () => void;
	} = $props();

	const open = $derived(view.decisions.filter((d) => !d.sent));
	const under = $derived(view.tasks.filter((t) => t.row === 'under'));
	const landed = $derived(landedToday(view.tasks, now));
	const summary = $derived(homeSummary(view, now));
	const date = $derived(
		new Date(now).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
	);
	/** The newest four: the fleet's events and Health's dated lines together. */
	const latest = $derived(
		[
			...view.fleet.events.map((e) => ({ at: e.at, text: e.text })),
			...view.health.lines
				.filter((l) => l.at)
				.map((l) => ({ at: Date.parse(l.at!), text: `${l.label}: ${l.text}` }))
		]
			.filter((e) => !Number.isNaN(e.at))
			.sort((a, b) => b.at - a.at)
			.slice(0, 4)
	);
</script>

<section class="screen" aria-label="Home">
	<header class="hdr">
		<div class="bar">
			<span class="watch" class:off={!view.onWatch}
				><span class="dot"></span>{view.onWatch ? 'On watch' : 'Off watch'}</span
			>
			<div class="end">
				<button type="button" class="pill icon" aria-label="Terminal" onclick={onterminal}
					><SquareTerminal size={16} aria-hidden="true" /></button
				>
				<button type="button" class="pill icon" aria-label="Vault" onclick={onvault}
					><KeyRound size={16} aria-hidden="true" /></button
				>
				<a class="pill" href={full} data-sveltekit-reload
					>Full Wheelhouse <ArrowUpRight size={14} aria-hidden="true" /></a
				>
			</div>
		</div>
		<h1>{greeting(new Date(now))}, <em>Captain</em></h1>
		<div class="sub">{date}{view.home ? ` · ${view.home}` : ''}</div>
	</header>

	<p class="summary">
		{#each summary as part, i (i)}{#if part.em}<em>{part.text}</em>{:else}{part.text}{/if}{/each}
	</p>

	{#if open.length}
		<div class="needtile">
			<div class="top">
				<span class="n">{open.length}</span><span class="l"
					>{open.length === 1 ? 'waits' : 'wait'} on you</span
				>
				<button type="button" class="all" onclick={ondecisions}>All</button>
			</div>
			{#each open.slice(0, 4) as d (d.id)}
				<button type="button" class="needrow" onclick={() => ondecision(d.id)}>
					<span class="t-gold"><KindIcon kind={d.kind} size={17} /></span>
					<span><span class="k">{d.taskTitle}</span>{d.title}</span>
					<ChevronRight class="chev" size={18} aria-hidden="true" />
				</button>
			{/each}
		</div>
	{/if}

	{#if under.length}
		<div class="sec">
			<span class="caps">Under way <span class="n">{under.length}</span></span><span class="rule"
			></span>
		</div>
		{#each under as t (t.id)}
			<button type="button" class="wayrow" onclick={() => ontask(t.id)}>
				<span class="t">{t.title}<span class="p">{t.project}</span></span>
				<Track steps={t.steps} tone={t.tone} busy={t.busy} />
				<span class="s t-{t.tone}" style="display:block">{t.line ?? t.status}</span>
			</button>
		{/each}
	{/if}

	{#if latest.length}
		<div class="sec"><span class="caps">Latest</span><span class="rule"></span></div>
		<div class="latest">
			{#each latest as e, i (i)}<span class="w">{hhmm(e.at)}</span><span>{e.text}</span>{/each}
		</div>
	{/if}

	{#if landed.length}
		<div class="sec">
			<span class="caps">Landed today <span class="n">{landed.length}</span></span><span
				class="rule"
			></span>
		</div>
		<div class="chips">
			{#each landed as t (t.id)}
				<button type="button" class="chip" onclick={() => ontask(t.id)}
					><span class="dot bg-teal"></span>{t.title}</button
				>
			{/each}
		</div>
	{/if}
</section>
