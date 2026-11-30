<script lang="ts">
	import { untrack } from 'svelte';
	import { Hourglass } from '@lucide/svelte';
	import JoinCopy from './JoinCopy.svelte';
	import { plural } from '$lib/format';
	import {
		AGENT_STATE,
		argsOf,
		cpuLabel,
		isLongRunning,
		minutesLabel,
		SECOND_MATE_LABEL,
		shortAge,
		shortId,
		utcMoment,
		type AgentState,
		type MonitorProgram,
		type MonitorSession,
		type MonitorSnapshot
	} from '$lib/monitor';
	import { bytes } from '$lib/soundings';

	/**
	 * The Monitor, at the top of the Health page: every Firstmate agent window as a card,
	 * every live Claude session as a row with the programs it started folded under it, and
	 * the programs that have run long called out above them, kept current while the page is
	 * open and visible. Read-only: it shows what the server read (command lines already
	 * masked) and can only copy a Join command for the captain to paste into a terminal.
	 */
	let {
		longRunningMinutes = 60,
		initial = null,
		onsnapshot
	}: {
		/** A program that has run longer than this many minutes is flagged. */
		longRunningMinutes?: number;
		/** A snapshot to start from (a page that already has one, or a test). */
		initial?: MonitorSnapshot | null;
		/** Hears each snapshot as it arrives (the page's at-a-glance header counts from it). */
		onsnapshot?: (snapshot: MonitorSnapshot) => void;
	} = $props();

	/** How often the page asks while it is open and visible. */
	const POLL_MS = 3000;
	/** Cards and rows listed before "Show all": the page stays short. */
	const AGENTS_SHOWN = 6;
	const SESSIONS_SHOWN = 5;
	const PROGRAMS_SHOWN = 5;
	const LONG_SHOWN = 4;

	let snap = $state<MonitorSnapshot | null>(untrack(() => initial));
	let stale = $state(false);
	let now = $state(Date.now());
	/** When the snapshot arrived, by this page's clock (the server's may be another computer's). */
	let receivedAt = $state(Date.now());
	let allSessions = $state(false);
	let allAgents = $state(false);
	/** Sessions (by pid) whose programs are listed in full. */
	let allPrograms = $state<number[]>([]);

	$effect(() => {
		let loading = false;
		async function load() {
			if (loading) return;
			loading = true;
			try {
				const r = await fetch('/api/soundings/monitor');
				if (!r.ok) throw new Error(String(r.status));
				snap = (await r.json()) as MonitorSnapshot;
				receivedAt = Date.now();
				stale = false;
				onsnapshot?.(snap);
			} catch {
				// Keep what is shown; the next round tries again.
				stale = true;
			} finally {
				loading = false;
				now = Date.now();
			}
		}
		const visible = () => document.visibilityState === 'visible';
		void load();
		const timer = setInterval(() => {
			now = Date.now();
			if (visible()) void load();
		}, POLL_MS);
		const onVisible = () => {
			if (visible()) void load();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	const long = (ageSec: number) => isLongRunning(ageSec, longRunningMinutes);
	/** Every long-running program, longest first, with the session that started it. */
	const longPrograms = $derived(
		(snap?.sessions ?? [])
			.flatMap((s) => s.programs.filter((p) => long(p.ageSec)).map((p) => ({ p, s })))
			.sort((a, b) => b.p.ageSec - a.p.ageSec)
	);
	const longCount = $derived(longPrograms.length);
	const updated = $derived(Math.max(0, Math.round((now - receivedAt) / 1000)));
	const runningAgents = $derived((snap?.agents ?? []).filter((a) => a.state === 'running').length);
	const mates = $derived((snap?.agents ?? []).filter((a) => a.secondMate).length);

	const dot: Record<AgentState, string> = {
		running: 'bg-success',
		'no-claude': 'bg-warning',
		dead: 'bg-danger'
	};
	const tone = { ok: 'text-success', warn: 'text-warning', fail: 'text-danger' } as const;
	const chip = 'rounded-full border px-2 py-0.5 text-xs';
	/** Second mates are brass elsewhere in Wheelhouse (their badge on a task card). */
	const mateChip = `${chip} shrink-0 border-brass/40 bg-brass/5 text-brass`;
	const mateTitle = 'Firstmate runs this window as a second mate, not as a worker';
	const longChip = `${chip} shrink-0 border-warning/40 bg-warning/5 text-warning`;

	const where = (s: MonitorSession) => s.cwdShort || s.cwd || 'no folder';
	const sessionMeta = (s: MonitorSession) =>
		[
			`up ${shortAge(s.ageSec)}`,
			cpuLabel(s.cpu),
			bytes(s.rssKb * 1024),
			s.tmux ? `tmux ${s.tmux.target}` : null,
			[s.kind, s.entrypoint].filter(Boolean).join(' · ') || null,
			s.version ? `v${s.version}` : null,
			s.sessionId ? shortId(s.sessionId) : null,
			`pid ${s.pid}`
		]
			.filter(Boolean)
			.join(' · ');
	const longIn = (s: MonitorSession) => s.programs.filter((p) => long(p.ageSec)).length;
</script>

{#snippet program(p: MonitorProgram)}
	<li
		class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1"
		style="padding-left: {(p.depth - 1) * 0.875}rem"
	>
		<span class="min-w-0 flex-1 truncate" title={p.command}>
			<span class="font-medium">{p.name}</span>
			<span class="font-mono text-[0.7rem] text-muted-foreground">{argsOf(p.command)}</span>
		</span>
		<span class="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
			{#if long(p.ageSec)}
				<span class={longChip} title="Running longer than {minutesLabel(longRunningMinutes)}"
					>long-running</span
				>
			{/if}
			{p.state} · {shortAge(p.ageSec)} · {cpuLabel(p.cpu)} · {bytes(p.rssKb * 1024)}
		</span>
	</li>
{/snippet}

<section class="mt-10" aria-labelledby="monitor-title" data-monitor>
	<h2 id="monitor-title" class="section-label">Running now</h2>
	{#if snap}
		<div class="mt-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
			<p class="text-sm" role="status">
				<span class="font-medium"
					>{snap.totals.sessions}
					{plural(snap.totals.sessions, 'session', 'sessions')} · {snap.totals.agents}
					{plural(snap.totals.agents, 'agent', 'agents')} · {snap.totals.programs}
					{plural(snap.totals.programs, 'program', 'programs')}</span
				>
				{#if longCount}<span class="font-medium text-warning">
						· {longCount} long-running</span
					>{/if}
				<span class="text-muted-foreground">
					· {stale ? 'could not refresh, showing' : 'updated'}
					{updated < 2 ? 'just now' : `${updated}s ago`}.</span
				>
			</p>
			<p class="text-xs text-muted-foreground">
				Join copies a command to paste into a terminal; this page runs nothing.
			</p>
		</div>
		{#each snap.notes as n, i (i)}
			<p class="mt-1 text-xs {n.level === 'warn' ? 'text-warning' : 'text-muted-foreground'}">
				{n.text}
			</p>
		{/each}

		<!-- What has run long, called out first -->
		{#if longCount}
			<div class="mt-5 rounded-xl border border-warning/40 bg-warning/5 p-4" data-long>
				<p class="flex items-center gap-2 text-sm font-medium">
					<Hourglass class="size-4 shrink-0 text-warning" aria-hidden="true" />
					{longCount}
					{plural(longCount, 'program has', 'programs have')} run longer than {minutesLabel(
						longRunningMinutes
					)}
				</p>
				<ul class="mt-2 space-y-1 text-sm">
					{#each longPrograms.slice(0, LONG_SHOWN) as { p, s } (`${s.pid}:${p.pid}`)}
						<li class="flex flex-wrap items-baseline justify-between gap-x-3">
							<span class="min-w-0 basis-full truncate sm:flex-1 sm:basis-auto" title={p.command}>
								<span class="font-medium">{p.name}</span>
								<span class="font-mono text-[0.7rem] text-muted-foreground"
									>{argsOf(p.command)}</span
								>
							</span>
							<span class="shrink-0 text-xs text-muted-foreground tabular-nums">
								<span class="font-medium text-warning">{shortAge(p.ageSec)}</span>
								· from {s.agentTask ? `fm-${s.agentTask}` : where(s)}
							</span>
						</li>
					{/each}
				</ul>
				{#if longCount > LONG_SHOWN}
					<p class="mt-1 text-xs text-muted-foreground">
						And {longCount - LONG_SHOWN} more under the sessions below.
					</p>
				{/if}
			</div>
		{/if}

		<!-- Firstmate agent windows -->
		<div class="mt-6 flex flex-wrap items-baseline justify-between gap-x-4">
			<h3 class="mono-label">Agents</h3>
			{#if snap.agents.length}
				<p class="text-xs text-muted-foreground">
					{runningAgents} with Claude running{#if mates}, {mates}
						{plural(mates, 'second mate', 'second mates')}{/if}
				</p>
			{/if}
		</div>
		{#if snap.agents.length}
			<ul class="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
				{#each allAgents ? snap.agents : snap.agents.slice(0, AGENTS_SHOWN) as a (`${a.session}:${a.windowIndex}`)}
					{@const st = AGENT_STATE[a.state]}
					<li
						class="flex flex-col rounded-xl border bg-card p-4 {a.state === 'dead'
							? 'border-danger/40'
							: a.secondMate
								? 'border-brass/40'
								: ''}"
						data-agent={a.taskId}
					>
						<div class="flex items-start justify-between gap-3">
							<div class="min-w-0">
								<p class="flex min-w-0 items-center gap-2">
									<span
										class="size-2 shrink-0 rounded-full {dot[a.state]} {a.state === 'running'
											? 'motion-safe:animate-pulse'
											: ''}"
										aria-hidden="true"
									></span>
									<span class="min-w-0 truncate font-medium" title={a.windowName}>{a.taskId}</span>
								</p>
								<p class="mt-1 flex flex-wrap items-center gap-2 text-xs">
									<span class={tone[st.tone]}>{st.label}</span>
									{#if a.secondMate}
										<span class={mateChip} title={mateTitle}>{SECOND_MATE_LABEL}</span>
									{/if}
								</p>
							</div>
							<JoinCopy join={a.join} />
						</div>
						<dl class="mt-4 grid grid-cols-3 gap-2 text-xs">
							<div>
								<dt class="text-muted-foreground">Up</dt>
								<dd class="mt-0.5 font-medium tabular-nums">{shortAge(a.ageSec)}</dd>
							</div>
							<div>
								<dt class="text-muted-foreground">Last active</dt>
								<dd class="mt-0.5 font-medium tabular-nums">
									{a.idleSec === null ? '–' : a.idleSec < 5 ? 'now' : `${shortAge(a.idleSec)} ago`}
								</dd>
							</div>
							<div>
								<dt class="text-muted-foreground">CPU · memory</dt>
								<dd class="mt-0.5 font-medium tabular-nums">
									{a.claude.length ? `${cpuLabel(a.cpu)} · ${bytes(a.rssKb * 1024)}` : '–'}
								</dd>
							</div>
						</dl>
						<p class="mt-3 border-t border-hair pt-2 font-mono text-[0.7rem] text-muted-foreground">
							window {a.target}
						</p>
					</li>
				{/each}
			</ul>
			{#if snap.agents.length > AGENTS_SHOWN}
				<button
					type="button"
					class="mt-2 cursor-pointer text-xs text-muted-foreground hover:text-foreground"
					onclick={() => (allAgents = !allAgents)}
				>
					{allAgents ? 'Show fewer' : `Show all ${snap.agents.length}`}
				</button>
			{/if}
		{:else}
			<p class="mt-2 text-sm text-muted-foreground">
				No Firstmate agent windows (tmux windows named fm-&lt;task&gt;).
			</p>
		{/if}

		<!-- Claude sessions, each with the programs it started -->
		<h3 class="mono-label mt-8">Claude sessions</h3>
		{#if snap.sessions.length}
			<ul class="mt-3 divide-y divide-hair rounded-xl border bg-card">
				{#each allSessions ? snap.sessions : snap.sessions.slice(0, SESSIONS_SHOWN) as s (s.pid)}
					{@const full = allPrograms.includes(s.pid)}
					{@const longHere = longIn(s)}
					<li class="px-4 py-3" data-session={s.pid}>
						<div class="flex items-start gap-3">
							<div class="min-w-0 flex-1">
								<p class="flex min-w-0 flex-wrap items-center gap-2 text-sm">
									<span class="min-w-0 truncate font-medium" title={s.cwd}>{where(s)}</span>
									{#if s.agentTask}
										<span
											class="{chip} shrink-0 font-mono text-[0.7rem] text-muted-foreground"
											title={s.secondMate ? 'Firstmate second mate' : 'Firstmate worker'}
											>fm-{s.agentTask}</span
										>
										{#if s.secondMate}
											<span class={mateChip} title={mateTitle}>{SECOND_MATE_LABEL}</span>
										{/if}
									{/if}
									{#if !s.tmux}
										<span class="{chip} shrink-0 text-muted-foreground">not in tmux</span>
									{/if}
								</p>
								<p
									class="mt-1 truncate text-xs text-muted-foreground tabular-nums"
									title="{sessionMeta(s)} · session {s.sessionId || 'unknown'} · started {utcMoment(
										s.startedAtMs
									)}"
								>
									{sessionMeta(s)}
								</p>
							</div>
							<JoinCopy join={s.join} />
						</div>
						{#if s.programs.length}
							<details class="group mt-2" data-programs={s.pid}>
								<summary
									class="cursor-pointer text-xs text-muted-foreground select-none hover:text-foreground"
								>
									{s.programCount}
									{plural(s.programCount, 'program', 'programs')} started{#if longHere}<span
											class="text-warning">, {longHere} long-running</span
										>{/if}
								</summary>
								<ul class="mt-1 border-l border-hair pl-3 text-sm">
									{#each full ? s.programs : s.programs.slice(0, PROGRAMS_SHOWN) as p (p.pid)}
										{@render program(p)}
									{/each}
								</ul>
								{#if s.programs.length > PROGRAMS_SHOWN}
									<button
										type="button"
										class="mt-1 cursor-pointer text-xs text-muted-foreground hover:text-foreground"
										onclick={() =>
											(allPrograms = full
												? allPrograms.filter((pid) => pid !== s.pid)
												: [...allPrograms, s.pid])}
									>
										{full ? 'Show fewer' : `Show all ${s.programs.length}`}
									</button>
								{/if}
								{#if s.programsHidden}
									<p class="mt-1 text-xs text-muted-foreground">
										{s.programsHidden} more not listed.
									</p>
								{/if}
							</details>
						{/if}
					</li>
				{/each}
			</ul>
			{#if snap.sessions.length > SESSIONS_SHOWN}
				<button
					type="button"
					class="mt-2 cursor-pointer text-xs text-muted-foreground hover:text-foreground"
					onclick={() => (allSessions = !allSessions)}
				>
					{allSessions ? 'Show fewer' : `Show all ${snap.sessions.length}`}
				</button>
			{/if}
		{:else}
			<p class="mt-2 text-sm text-muted-foreground">No live Claude sessions.</p>
		{/if}
	{:else}
		<p class="mt-3 text-sm text-muted-foreground" role="status">
			{stale ? 'Could not read what is running. Trying again.' : 'Reading what is running…'}
		</p>
	{/if}
</section>
