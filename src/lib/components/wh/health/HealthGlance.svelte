<script lang="ts">
	import { plural } from '$lib/format';
	import { isLongRunning, type MonitorSnapshot } from '$lib/monitor';
	import { bytes, type Finding, type SoundingsView } from '$lib/soundings';

	/**
	 * The top of the Health page: four readings to take in at a glance. Overall health (from
	 * Soundings' open findings), this computer's load and memory (from its last scan), and what
	 * is running (from the Monitor's latest snapshot).
	 */
	let {
		view,
		open,
		monitor,
		longRunningMinutes
	}: {
		view: SoundingsView;
		/** Findings not muted. */
		open: Finding[];
		monitor: MonitorSnapshot | null;
		longRunningMinutes: number;
	} = $props();

	type Tone = 'ok' | 'warn' | 'fail' | 'quiet';
	const text: Record<Tone, string> = {
		ok: 'text-success',
		warn: 'text-warning',
		fail: 'text-danger',
		quiet: 'text-muted-foreground'
	};
	const bar: Record<Tone, string> = {
		ok: 'bg-sea/70',
		warn: 'bg-warning',
		fail: 'bg-danger',
		quiet: 'bg-muted-foreground/40'
	};
	const dot: Record<Tone, string> = {
		ok: 'bg-success',
		warn: 'bg-warning',
		fail: 'bg-danger',
		quiet: 'bg-muted-foreground/50'
	};

	const m = $derived(view.machine);
	const serious = $derived(open.filter((f) => f.severity === 'serious').length);
	const warnings = $derived(open.filter((f) => f.severity === 'warning').length);
	const overall = $derived.by((): { tone: Tone; word: string; detail: string } => {
		if (!view.enabled) return { tone: 'quiet', word: 'Not watched', detail: 'Soundings is off.' };
		if (!m) return { tone: 'quiet', word: 'Sounding…', detail: 'The first scan is under way.' };
		if (serious)
			return {
				tone: 'fail',
				word: `${serious} serious`,
				detail: `${serious + warnings} ${plural(serious + warnings, 'thing wants', 'things want')} a look.`
			};
		if (warnings)
			return {
				tone: 'warn',
				word: `${warnings} to look at`,
				detail: `${warnings} ${plural(warnings, 'warning', 'warnings')} open.`
			};
		return { tone: 'ok', word: 'All quiet', detail: 'Nothing open.' };
	});

	const load = $derived.by(() => {
		if (!m) return null;
		const share = m.cpus ? m.load[0] / m.cpus : 0;
		const tone: Tone = share >= 1 ? 'fail' : share >= 0.75 ? 'warn' : 'ok';
		return { share, tone };
	});

	const memory = $derived.by(() => {
		if (!m) return null;
		const { availableBytes, totalBytes, pressure } = m.memory;
		const used = availableBytes !== null && totalBytes ? 1 - availableBytes / totalBytes : null;
		const tone: Tone = pressure === 'critical' ? 'fail' : pressure === 'warn' ? 'warn' : 'ok';
		const word =
			pressure === 'critical' ? 'Critical' : pressure === 'warn' ? 'Under pressure' : 'Normal';
		return { used, tone, word };
	});

	const running = $derived.by(() => {
		if (!monitor) return null;
		const agents = monitor.agents.filter((a) => a.state === 'running').length;
		const down = monitor.agents.filter((a) => a.state !== 'running').length;
		const mates = monitor.agents.filter((a) => a.secondMate).length;
		const long = monitor.sessions.reduce(
			(n, s) => n + s.programs.filter((p) => isLongRunning(p.ageSec, longRunningMinutes)).length,
			0
		);
		return { agents, down, mates, long };
	});

	const pct = (share: number) => `${Math.round(Math.min(1, Math.max(0, share)) * 100)}%`;
</script>

<section class="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="At a glance" data-glance>
	<!-- Overall -->
	<div class="rounded-xl border bg-card p-4" data-glance-overall>
		<p class="mono-label">Overall</p>
		<p class="mt-3 flex items-center gap-2">
			<span class="size-2.5 shrink-0 rounded-full {dot[overall.tone]}" aria-hidden="true"></span>
			<span class="font-title text-2xl leading-none {text[overall.tone]}">{overall.word}</span>
		</p>
		<p class="mt-2 text-xs text-muted-foreground">{overall.detail}</p>
	</div>

	<!-- Load -->
	<div class="rounded-xl border bg-card p-4" data-glance-load>
		<p class="mono-label">Load</p>
		{#if m && load}
			<p class="mt-3 flex items-baseline gap-1.5">
				<span class="font-title text-2xl leading-none tabular-nums {text[load.tone]}"
					>{m.load[0].toFixed(1)}</span
				>
				<span class="text-xs text-muted-foreground">on {m.cpus} cores</span>
			</p>
			<div class="mt-2.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
				<div class="h-full {bar[load.tone]}" style="width: {pct(load.share)}"></div>
			</div>
			<p class="mt-1.5 text-xs text-muted-foreground tabular-nums">
				5 min {m.load[1].toFixed(1)} · 15 min {m.load[2].toFixed(1)}
			</p>
		{:else}
			<p class="mt-3 font-title text-2xl leading-none text-muted-foreground">–</p>
			<p class="mt-2 text-xs text-muted-foreground">Not scanned yet.</p>
		{/if}
	</div>

	<!-- Memory -->
	<div class="rounded-xl border bg-card p-4" data-glance-memory>
		<p class="mono-label">Memory</p>
		{#if m && memory}
			<p class="mt-3 font-title text-2xl leading-none {text[memory.tone]}">{memory.word}</p>
			{#if memory.used !== null}
				<div class="mt-2.5 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
					<div class="h-full {bar[memory.tone]}" style="width: {pct(memory.used)}"></div>
				</div>
				<p class="mt-1.5 text-xs text-muted-foreground tabular-nums">
					{bytes(m.memory.availableBytes ?? 0)} free of {bytes(m.memory.totalBytes)}
				</p>
			{/if}
		{:else}
			<p class="mt-3 font-title text-2xl leading-none text-muted-foreground">–</p>
			<p class="mt-2 text-xs text-muted-foreground">Not scanned yet.</p>
		{/if}
	</div>

	<!-- Running -->
	<div class="rounded-xl border bg-card p-4" data-glance-running>
		<p class="mono-label">Agents running</p>
		{#if monitor && running}
			<p class="mt-3 flex items-baseline gap-1.5">
				<span class="font-title text-2xl leading-none tabular-nums">{running.agents}</span>
				<span class="text-xs text-muted-foreground"
					>of {monitor.totals.agents} · {monitor.totals.sessions}
					{plural(monitor.totals.sessions, 'session', 'sessions')}</span
				>
			</p>
			<p class="mt-2 flex flex-wrap gap-1.5 text-xs">
				{#if running.mates}
					<span class="rounded-full border border-brass/40 bg-brass/5 px-2 py-0.5 text-brass"
						>{running.mates} {plural(running.mates, 'second mate', 'second mates')}</span
					>
				{/if}
				{#if running.long}
					<span class="rounded-full border border-warning/40 bg-warning/5 px-2 py-0.5 text-warning"
						>{running.long} long-running</span
					>
				{/if}
				{#if running.down}
					<span class="rounded-full border border-danger/40 bg-danger/5 px-2 py-0.5 text-danger"
						>{running.down} without Claude</span
					>
				{/if}
				{#if !running.mates && !running.long && !running.down}
					<span class="text-muted-foreground">{monitor.totals.programs} programs started</span>
				{/if}
			</p>
		{:else}
			<p class="mt-3 font-title text-2xl leading-none text-muted-foreground">–</p>
			<p class="mt-2 text-xs text-muted-foreground">Reading what is running…</p>
		{/if}
	</div>
</section>
