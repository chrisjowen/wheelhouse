<script lang="ts">
	import { plural } from '$lib/format';
	import {
		argsOf,
		cpuLabel,
		isLongRunning,
		minutesLabel,
		shortAge,
		type MonitorProgram
	} from '$lib/monitor';
	import { bytes } from '$lib/soundings';

	/**
	 * The programs a Claude session started, folded under its row or its agent's card: each
	 * with the ports it listens on, its CPU, memory and age, the long-running ones flagged,
	 * five until Show all. Command lines arrive masked; they are shown as text.
	 */
	let {
		programs,
		count = programs.length,
		hidden = 0,
		ports = {},
		longRunningMinutes,
		key
	}: {
		programs: MonitorProgram[];
		/** Every program below, including those the snapshot left out. */
		count?: number;
		/** Programs the snapshot left out (its caps). */
		hidden?: number;
		/** The TCP ports each process listens on, by pid (from Soundings' last scan). */
		ports?: Record<number, number[]>;
		longRunningMinutes: number;
		/** What the list belongs to, for tests and links: a session's pid or an agent's task. */
		key: string | number;
	} = $props();

	const SHOWN = 5;
	let all = $state(false);
	const long = (p: MonitorProgram) => isLongRunning(p.ageSec, longRunningMinutes);
	const longCount = $derived(programs.filter(long).length);
	const listening = $derived(programs.filter((p) => ports[p.pid]?.length).length);
	const cell = 'tabular-nums @md:w-16 @md:text-right';
</script>

<details class="group mt-3 rounded-lg border border-hair bg-muted/30" data-programs={key}>
	<summary
		class="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-xs select-none [&::-webkit-details-marker]:hidden"
	>
		<span
			class="inline-block text-muted-foreground transition-transform group-open:rotate-90"
			aria-hidden="true">›</span
		>
		<span class="font-medium">Programs</span>
		<span class="text-muted-foreground">{count}</span>
		{#if listening}
			<span class="text-muted-foreground">· {listening} listening</span>
		{/if}
		{#if longCount}
			<span
				class="rounded-full border border-warning/40 bg-warning/5 px-2 py-0.5 text-warning"
				title="Running longer than {minutesLabel(longRunningMinutes)}"
				>{longCount} long-running</span
			>
		{/if}
	</summary>
	<!-- Laid out by its own width: a table in a session row, stacked in an agent card. -->
	<div class="@container border-t border-hair px-3 pt-1 pb-2">
		<div
			class="hidden gap-3 py-1 text-[0.65rem] tracking-wider text-muted-foreground uppercase @md:flex"
			aria-hidden="true"
		>
			<span class="flex-1">Program</span>
			<span class="w-24 text-right">Ports</span>
			<span class={cell}>CPU</span>
			<span class={cell}>Memory</span>
			<span class={cell}>Up</span>
		</div>
		<ul class="divide-y divide-hair/60 text-sm">
			{#each all ? programs : programs.slice(0, SHOWN) as p (p.pid)}
				<li
					class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5"
					style="padding-left: {(p.depth - 1) * 0.875}rem"
					data-program={p.pid}
				>
					<span class="min-w-0 basis-full truncate @md:flex-1 @md:basis-0" title={p.command}>
						<span class="font-medium">{p.name}</span>
						<span class="font-mono text-[0.7rem] text-muted-foreground">{argsOf(p.command)}</span>
					</span>
					<span class="flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground">
						<span class="flex gap-1 empty:hidden @md:min-w-24 @md:justify-end @md:empty:flex">
							{#each ports[p.pid] ?? [] as port (port)}
								<span class="rounded border border-sea/40 px-1 font-mono text-[0.7rem] text-sea"
									>:{port}</span
								>
							{/each}
						</span>
						<span class={cell}><span class="mr-1 @md:hidden">CPU</span>{cpuLabel(p.cpu)}</span>
						<span class={cell}>{bytes(p.rssKb * 1024)}</span>
						<span class="{cell} {long(p) ? 'font-medium text-warning' : ''}"
							><span class="mr-1 @md:hidden">up</span>{shortAge(p.ageSec)}</span
						>
					</span>
				</li>
			{/each}
		</ul>
		{#if programs.length > SHOWN}
			<button
				type="button"
				class="mt-1 cursor-pointer text-xs text-muted-foreground hover:text-foreground"
				onclick={() => (all = !all)}
			>
				{all ? 'Show fewer' : `Show all ${programs.length}`}
			</button>
		{/if}
		{#if hidden}
			<p class="mt-1 text-xs text-muted-foreground">
				{hidden} more {plural(hidden, 'program', 'programs')} not listed.
			</p>
		{/if}
	</div>
</details>
