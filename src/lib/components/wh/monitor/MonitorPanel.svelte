<script lang="ts">
	import { untrack } from 'svelte';
	import JoinCopy from './JoinCopy.svelte';
	import { plural } from '$lib/format';
	import {
		AGENT_STATE,
		argsOf,
		cpuLabel,
		isLongRunning,
		SECOND_MATE_LABEL,
		shortAge,
		shortId,
		utcMoment,
		type AgentState,
		type MonitorSession,
		type MonitorSnapshot
	} from '$lib/monitor';
	import { bytes } from '$lib/soundings';

	/**
	 * The Monitor, at the top of the Health page: every live Claude session,
	 * every Firstmate agent window and the programs each session started, kept
	 * current while the page is open and visible. Read-only: it shows what the
	 * server read (command lines already masked) and can only copy a Join
	 * command for the captain to paste into a terminal.
	 */
	let {
		longRunningMinutes = 60,
		initial = null
	}: {
		/** A program that has run longer than this many minutes is flagged. */
		longRunningMinutes?: number;
		/** A snapshot to start from (a page that already has one, or a test). */
		initial?: MonitorSnapshot | null;
	} = $props();

	/** How often the page asks while it is open and visible. */
	const POLL_MS = 3000;
	/** Rows listed before "Show all": the page stays short. */
	const SHOWN = 5;
	const PROGRAMS_SHOWN = 5;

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
	const longCount = $derived(
		snap
			? snap.sessions.reduce((n, s) => n + s.programs.filter((p) => long(p.ageSec)).length, 0)
			: 0
	);
	const withPrograms = $derived((snap?.sessions ?? []).filter((s) => s.programs.length));
	const updated = $derived(Math.max(0, Math.round((now - receivedAt) / 1000)));

	const dot: Record<AgentState, string> = {
		running: 'bg-success',
		'no-claude': 'bg-warning',
		dead: 'bg-danger'
	};
	const chip = 'rounded-full border px-2 py-0.5 text-xs';
	/** Second mates are brass elsewhere in Wheelhouse (their badge on a task card). */
	const mateChip = `${chip} shrink-0 border-brass/40 text-brass`;
	const mateTitle = 'Firstmate runs this window as a second mate, not as a worker';

	const where = (s: MonitorSession) => s.cwdShort || s.cwd || 'no folder';
	const sessionMeta = (s: MonitorSession) =>
		[
			[s.kind, s.entrypoint].filter(Boolean).join(' · ') || null,
			`up ${shortAge(s.ageSec)}`,
			`pid ${s.pid}`,
			s.tmux ? `tmux ${s.tmux.target}` : 'not in tmux',
			cpuLabel(s.cpu),
			bytes(s.rssKb * 1024),
			s.version ? `v${s.version}` : null,
			s.sessionId ? shortId(s.sessionId) : null
		]
			.filter(Boolean)
			.join(' · ');
</script>

<section class="mt-8" aria-labelledby="monitor-title" data-monitor>
	<h2 id="monitor-title" class="section-label">Running now</h2>
	{#if snap}
		<p class="mt-3 text-sm" role="status">
			<span class="font-medium"
				>{snap.totals.sessions}
				{plural(snap.totals.sessions, 'session', 'sessions')} · {snap.totals.agents}
				{plural(snap.totals.agents, 'agent', 'agents')} · {snap.totals.programs}
				{plural(snap.totals.programs, 'program', 'programs')}</span
			>
			{#if longCount}<span class="font-medium text-warning"> · {longCount} long-running</span>{/if}
			<span class="text-muted-foreground">
				· {stale ? 'could not refresh, showing' : 'updated'}
				{updated < 2 ? 'just now' : `${updated}s ago`}.</span
			>
		</p>
		<p class="mt-1 text-xs text-muted-foreground">
			Join copies a command to paste into a terminal; this page runs nothing.
		</p>
		{#each snap.notes as n, i (i)}
			<p class="mt-1 text-xs {n.level === 'warn' ? 'text-warning' : 'text-muted-foreground'}">
				{n.text}
			</p>
		{/each}

		<!-- Claude sessions -->
		<h3 class="mono-label mt-5">Claude sessions</h3>
		{#if snap.sessions.length}
			<ul class="mt-2 divide-y">
				{#each allSessions ? snap.sessions : snap.sessions.slice(0, SHOWN) as s (s.pid)}
					<li class="flex items-center gap-3 py-2 first:pt-0 last:pb-0" data-session={s.pid}>
						<div class="min-w-0 flex-1">
							<p class="flex min-w-0 items-baseline gap-2 text-sm">
								<span class="min-w-0 truncate font-medium" title={s.cwd}>{where(s)}</span>
								{#if s.agentTask}
									<span
										class="{chip} shrink-0 border-sea/40 text-sea"
										title={s.secondMate ? 'Firstmate second mate' : 'Firstmate worker'}
										>fm-{s.agentTask}</span
									>
									{#if s.secondMate}
										<span class={mateChip} title={mateTitle}>{SECOND_MATE_LABEL}</span>
									{/if}
								{/if}
							</p>
							<p
								class="truncate text-xs text-muted-foreground tabular-nums"
								title="{sessionMeta(s)} · session {s.sessionId || 'unknown'} · started {utcMoment(
									s.startedAtMs
								)}"
							>
								{sessionMeta(s)}
							</p>
						</div>
						<JoinCopy join={s.join} />
					</li>
				{/each}
			</ul>
			{#if snap.sessions.length > SHOWN}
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

		<!-- Firstmate agent windows -->
		<h3 class="mono-label mt-5">Agents</h3>
		{#if snap.agents.length}
			<ul class="mt-2 divide-y">
				{#each allAgents ? snap.agents : snap.agents.slice(0, SHOWN) as a (`${a.session}:${a.windowIndex}`)}
					<li class="flex items-center gap-3 py-2 first:pt-0 last:pb-0" data-agent={a.taskId}>
						<span
							class="size-2 shrink-0 rounded-full {dot[a.state]}"
							title={AGENT_STATE[a.state].label}
							aria-hidden="true"
						></span>
						<div class="min-w-0 flex-1">
							<p class="flex min-w-0 items-baseline gap-2 text-sm">
								<span class="min-w-0 truncate font-medium" title={a.windowName}>{a.taskId}</span>
								{#if a.secondMate}
									<span class={mateChip} title={mateTitle}>{SECOND_MATE_LABEL}</span>
								{/if}
								<span class="shrink-0 text-xs text-muted-foreground"
									>{AGENT_STATE[a.state].label}</span
								>
							</p>
							<p class="truncate text-xs text-muted-foreground tabular-nums">
								{[
									`window ${a.target}`,
									a.ageSec === null ? null : `up ${shortAge(a.ageSec)}`,
									a.idleSec === null ? null : `active ${shortAge(a.idleSec)} ago`,
									a.claude.length ? `${cpuLabel(a.cpu)} · ${bytes(a.rssKb * 1024)}` : null
								]
									.filter(Boolean)
									.join(' · ')}
							</p>
						</div>
						<JoinCopy join={a.join} />
					</li>
				{/each}
			</ul>
			{#if snap.agents.length > SHOWN}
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

		<!-- Programs the sessions started -->
		<details class="mt-5" data-programs>
			<summary class="cursor-pointer text-sm">
				<span class="mono-label">Programs started by Claude</span>
				<span class="ml-2 text-muted-foreground">
					{snap.totals.programs}{#if longCount}, {longCount} long-running{/if}</span
				>
			</summary>
			{#if withPrograms.length}
				<div class="mt-3 space-y-4">
					{#each withPrograms as s (s.pid)}
						{@const full = allPrograms.includes(s.pid)}
						<div>
							<p class="truncate text-sm font-medium" title={s.cwd}>
								claude {s.pid}
								<span class="font-normal text-muted-foreground"
									>· {s.agentTask ? `agent fm-${s.agentTask}` : where(s)} · {s.programCount}
									{plural(s.programCount, 'program', 'programs')}</span
								>
							</p>
							<ul class="mt-1 space-y-1 text-sm">
								{#each full ? s.programs : s.programs.slice(0, PROGRAMS_SHOWN) as p (p.pid)}
									<li
										class="flex justify-between gap-3"
										style="padding-left: {(p.depth - 1) * 0.75}rem"
									>
										<span class="min-w-0 truncate" title={p.command}>
											<span class="font-medium">{p.name}</span>
											<span class="text-xs text-muted-foreground">{argsOf(p.command)}</span>
										</span>
										<span
											class="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums"
										>
											{#if long(p.ageSec)}
												<span
													class="{chip} border-warning/40 bg-warning/5 text-warning"
													title="Running longer than {longRunningMinutes} minutes"
													>long-running</span
												>
											{/if}
											{p.state} · {shortAge(p.ageSec)} · {cpuLabel(p.cpu)} · {bytes(p.rssKb * 1024)}
										</span>
									</li>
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
						</div>
					{/each}
				</div>
			{:else}
				<p class="mt-2 text-sm text-muted-foreground">
					{snap.sessions.length
						? 'No session has started a program.'
						: 'No sessions, so no programs.'}
				</p>
			{/if}
		</details>
	{:else}
		<p class="mt-3 text-sm text-muted-foreground" role="status">
			{stale ? 'Could not read what is running. Trying again.' : 'Reading what is running…'}
		</p>
	{/if}
</section>
