<script lang="ts">
	import {
		argsOf,
		cpuLabel,
		isLongRunning,
		minutesLabel,
		shortAge,
		type MonitorProcess,
		type MonitorSession
	} from '$lib/monitor';
	import { bytes } from '$lib/soundings';

	/**
	 * Top processes: the busiest on this whole computer, from the Monitor's `ps` read, sorted
	 * by CPU or by memory. A CPU or memory hog (by Soundings' own thresholds) is flagged, and
	 * so is a program a Claude session started that has run long. Read-only and masked.
	 */
	let {
		top,
		sessions,
		ports = {},
		cpuPercent,
		memoryGb,
		longRunningMinutes
	}: {
		top: MonitorProcess[];
		/** The live sessions, to say which one started a process. */
		sessions: MonitorSession[];
		ports?: Record<number, number[]>;
		/** A process above this much of a core is a CPU hog. */
		cpuPercent: number;
		/** A process holding more than this is a memory hog. */
		memoryGb: number;
		longRunningMinutes: number;
	} = $props();

	const SHOWN = 10;
	let by = $state<'cpu' | 'memory'>('cpu');
	let all = $state(false);

	const sorted = $derived(
		[...top].sort((a, b) =>
			by === 'cpu' ? b.cpu - a.cpu || b.rssKb - a.rssKb : b.rssKb - a.rssKb || b.cpu - a.cpu
		)
	);
	const sessionBy = $derived(new Map(sessions.map((s) => [s.pid, s])));
	const from = (p: MonitorProcess) => {
		const s = p.sessionPid === null ? null : sessionBy.get(p.sessionPid);
		if (!s) return null;
		if (s.pid === p.pid) return 'Claude session';
		return s.agentTask ? `fm-${s.agentTask}` : s.cwdShort || s.cwd;
	};
	const cpuHog = (p: MonitorProcess) => p.cpu >= cpuPercent;
	const memHog = (p: MonitorProcess) => p.rssKb * 1024 >= memoryGb * 1024 ** 3;
	const long = (p: MonitorProcess) =>
		p.sessionPid !== null && p.sessionPid !== p.pid && isLongRunning(p.ageSec, longRunningMinutes);
	const flagged = $derived(top.filter((p) => cpuHog(p) || memHog(p)).length);

	const chip = 'rounded-full border px-2 py-0.5 text-[0.7rem] shrink-0';
	const cell = 'tabular-nums @md:w-16 @md:text-right';
	const tab = (on: boolean) =>
		`cursor-pointer rounded-md px-2.5 py-1 text-xs ${on ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground'}`;
</script>

<section aria-labelledby="top-title" data-top>
	<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
		<div class="flex items-baseline gap-3">
			<h3 id="top-title" class="mono-label">Top processes</h3>
			{#if flagged}
				<span class="text-xs text-danger">{flagged} over the hog thresholds</span>
			{/if}
		</div>
		<div class="flex rounded-lg bg-muted p-0.5" role="group" aria-label="Sort by">
			<button
				type="button"
				class={tab(by === 'cpu')}
				aria-pressed={by === 'cpu'}
				onclick={() => (by = 'cpu')}>By CPU</button
			>
			<button
				type="button"
				class={tab(by === 'memory')}
				aria-pressed={by === 'memory'}
				onclick={() => (by = 'memory')}>By memory</button
			>
		</div>
	</div>
	{#if sorted.length}
		<div class="@container mt-3 rounded-xl border bg-card px-4 py-2">
			<div
				class="hidden gap-3 py-1 text-[0.65rem] tracking-wider text-muted-foreground uppercase @md:flex"
				aria-hidden="true"
			>
				<span class="flex-1">Process</span>
				<span class="w-24 text-right">Ports</span>
				<span class={cell}>CPU</span>
				<span class={cell}>Memory</span>
				<span class={cell}>Up</span>
			</div>
			<ol class="divide-y divide-hair text-sm">
				{#each all ? sorted : sorted.slice(0, SHOWN) as p (p.pid)}
					{@const origin = from(p)}
					<li class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2" data-process={p.pid}>
						<div class="min-w-0 basis-full @md:flex-1 @md:basis-0">
							<p class="truncate" title={p.command}>
								<span class="font-medium">{p.name}</span>
								<span class="font-mono text-[0.7rem] text-muted-foreground"
									>{argsOf(p.command)}</span
								>
							</p>
							{#if origin || cpuHog(p) || memHog(p) || long(p)}
								<p class="mt-1 flex flex-wrap items-center gap-1.5">
									{#if cpuHog(p)}
										<span
											class="{chip} border-danger/40 bg-danger/5 text-danger"
											title="Above {cpuPercent}% of a core">CPU hog</span
										>
									{/if}
									{#if memHog(p)}
										<span
											class="{chip} border-danger/40 bg-danger/5 text-danger"
											title="Holding more than {memoryGb} GB">Memory hog</span
										>
									{/if}
									{#if long(p)}
										<span
											class="{chip} border-warning/40 bg-warning/5 text-warning"
											title="Started by Claude, running longer than {minutesLabel(
												longRunningMinutes
											)}">long-running</span
										>
									{/if}
									{#if origin}
										<span class="{chip} font-mono text-muted-foreground">{origin}</span>
									{/if}
								</p>
							{/if}
						</div>
						<span class="flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground">
							<span class="flex gap-1 empty:hidden @md:min-w-24 @md:justify-end @md:empty:flex">
								{#each ports[p.pid] ?? [] as port (port)}
									<span class="rounded border border-sea/40 px-1 font-mono text-[0.7rem] text-sea"
										>:{port}</span
									>
								{/each}
							</span>
							<span
								class="{cell} {cpuHog(p)
									? 'font-medium text-danger'
									: by === 'cpu'
										? 'font-medium text-foreground'
										: ''}"><span class="mr-1 @md:hidden">CPU</span>{cpuLabel(p.cpu)}</span
							>
							<span
								class="{cell} {memHog(p)
									? 'font-medium text-danger'
									: by === 'memory'
										? 'font-medium text-foreground'
										: ''}">{bytes(p.rssKb * 1024)}</span
							>
							<span class={cell}><span class="mr-1 @md:hidden">up</span>{shortAge(p.ageSec)}</span>
						</span>
					</li>
				{/each}
			</ol>
			{#if sorted.length > SHOWN}
				<button
					type="button"
					class="mt-1 mb-1 cursor-pointer text-xs text-muted-foreground hover:text-foreground"
					onclick={() => (all = !all)}
				>
					{all ? 'Show fewer' : `Show all ${sorted.length}`}
				</button>
			{/if}
		</div>
	{:else}
		<p class="mt-2 text-sm text-muted-foreground">The process list could not be read.</p>
	{/if}
</section>
