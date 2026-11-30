<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { BellOff, Bell, RotateCw, ScrollText } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import HealthGlance from '$lib/components/wh/health/HealthGlance.svelte';
	import MonitorPanel from '$lib/components/wh/monitor/MonitorPanel.svelte';
	import Switch from '$lib/components/wh/Switch.svelte';
	import {
		AGENT_STATE,
		isLongRunning,
		minutesLabel,
		shortAge,
		type MonitorSnapshot
	} from '$lib/monitor';
	import { sendToInbox } from '$lib/client/chat.svelte';
	import { SESSION_HEADER } from '$lib/client/messages';
	import { digest } from '$lib/bell';
	import { ago, clock } from '$lib/format';
	import {
		bytes,
		DEFAULT_SOUNDINGS_SETTINGS,
		severityLabel,
		span,
		type Finding,
		type Severity,
		type SoundingsSettings,
		type SoundingsView
	} from '$lib/soundings';

	let { data } = $props();
	// Follows the page's data (read again after Soundings is switched on or off), and the
	// page's own refreshes and answers in between.
	let view = $derived<SoundingsView>(data.view);
	/** The TCP ports each process listens on, from Soundings' last scan. */
	const ports = $derived(
		(view.machine?.listeners ?? []).reduce<Record<number, number[]>>((out, l) => {
			(out[l.pid] ??= []).push(l.port);
			return out;
		}, {})
	);
	/** The Monitor's latest snapshot, for the at-a-glance header. */
	let monitor = $state<MonitorSnapshot | null>(null);
	let now = $state(Date.now());
	let busy = $state<'scan' | 'report' | 'settings' | null>(null);
	let problem = $state('');
	let saved = $state('');
	/** Requests to Firstmate sent from this page, by finding id: sending, sent, or why it failed. */
	let asked = $state<Record<string, { state: 'sending' | 'sent' | 'failed'; text?: string }>>({});

	const token = () => page.data.sessionToken as string;
	const open = $derived(view.findings.filter((f) => !view.muted.includes(f.id)));
	const muted = $derived(view.findings.filter((f) => view.muted.includes(f.id)));
	const latest = $derived(view.reports[0] ?? null);
	const older = $derived(view.reports.slice(1, 12));
	const m = $derived(view.machine);
	const v = $derived(view.vitals);

	/* ---------------------------------------------------------------- tabs */

	const TABS = ['overview', 'running', 'processes', 'findings'] as const;
	const TAB_LABEL = {
		overview: 'Overview',
		running: 'Running now',
		processes: 'Processes',
		findings: 'Findings'
	} as const;
	type Tab = (typeof TABS)[number];
	const asTab = (t: string | null): Tab => (TABS.includes(t as Tab) ? (t as Tab) : 'overview');
	let tab = $state<Tab>(untrack(() => asTab(page.url.searchParams.get('tab'))));
	/** Open a tab, and keep it in the address so a link (or a reload) opens it. */
	function show(t: Tab) {
		tab = t;
		try {
			const url = new URL(page.url);
			if (t === 'overview') url.searchParams.delete('tab');
			else url.searchParams.set('tab', t);
			replaceState(url, page.state);
		} catch {
			// Before the router has started: the tab still opens.
		}
	}

	type Attention = { tone: 'fail' | 'warn'; text: string; detail: string; tab: Tab };
	/** What wants a look, worst first: the Overview lists these and nothing else. */
	const attention = $derived.by((): Attention[] => {
		const out: Attention[] = [];
		for (const f of open.filter((f) => f.severity !== 'info'))
			out.push({
				tone: f.severity === 'serious' ? 'fail' : 'warn',
				text: f.title,
				detail: f.detail,
				tab: 'findings'
			});
		for (const a of monitor?.agents ?? [])
			if (a.state !== 'running')
				out.push({
					tone: a.state === 'dead' ? 'fail' : 'warn',
					text: `${a.taskId}: ${AGENT_STATE[a.state].label.replace(/^W/, 'w')}`,
					detail: `Window ${a.target}${a.idleSec === null ? '' : `, last active ${shortAge(a.idleSec)} ago`}.`,
					tab: 'running'
				});
		const long = (monitor?.sessions ?? []).flatMap((s) =>
			s.programs.filter((p) => isLongRunning(p.ageSec, view.settings.longRunningMinutes))
		);
		if (long.length)
			out.push({
				tone: 'warn',
				text: `${long.length} ${long.length === 1 ? 'program Claude started has' : 'programs Claude started have'} run longer than ${minutesLabel(view.settings.longRunningMinutes)}`,
				detail: [...new Set(long.sort((a, b) => b.ageSec - a.ageSec).map((p) => p.name))]
					.slice(0, 4)
					.join(', '),
				tab: 'running'
			});
		for (const p of monitor?.top ?? []) {
			if (p.cpu >= view.settings.cpuPercent)
				out.push({
					tone: 'warn',
					text: `${p.name} is using ${Math.round(p.cpu)}% of a core`,
					detail: `Up ${shortAge(p.ageSec)}, holding ${bytes(p.rssKb * 1024)}.`,
					tab: 'processes'
				});
			if (p.rssKb * 1024 >= view.settings.processMemoryGb * 1024 ** 3)
				out.push({
					tone: 'warn',
					text: `${p.name} holds ${bytes(p.rssKb * 1024)} of memory`,
					detail: `Up ${shortAge(p.ageSec)}.`,
					tab: 'processes'
				});
		}
		return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'fail' ? -1 : 1));
	});

	/** Soundings on or off: a feature setting, saved like the others, kept here on its own page. */
	async function setWatch(on: boolean) {
		busy = 'settings';
		problem = '';
		try {
			const r = await fetch('/api/features', {
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: token() },
				body: JSON.stringify({ feature: 'soundings', enabled: on })
			});
			const out = (await r.json()) as { message?: string };
			if (!r.ok) throw new Error(out.message ?? 'Could not switch Soundings.');
			await invalidateAll();
		} catch (e) {
			problem = (e as Error).message;
		} finally {
			busy = null;
		}
	}

	// The page keeps itself current: the server scans and judges on its own.
	$effect(() => {
		const t = setInterval(() => {
			now = Date.now();
			if (document.visibilityState === 'visible') void refresh();
		}, 20_000);
		return () => clearInterval(t);
	});

	async function refresh() {
		try {
			const r = await fetch('/api/soundings');
			if (r.ok) view = (await r.json()) as SoundingsView;
		} catch {
			// the next round tries again
		}
	}

	async function post(body: object, kind: 'scan' | 'report' | null = null) {
		busy = kind;
		problem = '';
		try {
			const r = await fetch('/api/soundings', {
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: token() },
				body: JSON.stringify(body)
			});
			const out = (await r.json()) as SoundingsView & { message?: string };
			if (!r.ok) throw new Error(out.message ?? `Wheelhouse answered ${r.status}.`);
			view = out;
			now = Date.now();
		} catch (e) {
			problem = (e as Error).message;
		} finally {
			busy = null;
		}
	}

	async function ask(f: Finding) {
		if (!f.proposal) return;
		asked[f.id] = { state: 'sending' };
		const r = await sendToInbox(
			f.proposal.note,
			token(),
			null,
			`wh-soundings-${digest(`${f.id}:${f.firstSeen}`)}`
		);
		asked[f.id] = r.ok ? { state: 'sent' } : { state: 'failed', text: r.error };
	}

	/* ------------------------------------------------------------ settings */

	let form = $state<SoundingsSettings>(untrack(() => ({ ...data.view.settings })));
	let logDirs = $state(untrack(() => data.view.settings.logDirs.join('\n')));
	const FIELDS: { key: keyof SoundingsSettings; label: string; unit: string; step?: number }[] = [
		{ key: 'scanMinutes', label: 'Scan every', unit: 'minutes' },
		{ key: 'reportMinutes', label: 'Report every', unit: 'minutes' },
		{ key: 'restartsPerHour', label: 'Crash loop above', unit: 'restarts an hour' },
		{ key: 'cpuPercent', label: 'CPU hog above', unit: '% of a core' },
		{ key: 'cpuMinutes', label: '… for', unit: 'minutes' },
		{ key: 'processMemoryGb', label: 'Memory hog above', unit: 'GB', step: 0.5 },
		{ key: 'diskFreePercent', label: 'Disk nearly full below', unit: '% free' },
		{ key: 'logGb', label: 'Log file larger than', unit: 'GB', step: 0.1 },
		{ key: 'devServerDays', label: 'Dev server running over', unit: 'days', step: 0.5 },
		{ key: 'longRunningMinutes', label: 'Claude’s program long-running over', unit: 'minutes' },
		{ key: 'wheelhouseMemoryMb', label: 'Wheelhouse memory above', unit: 'MB' },
		{ key: 'eventLoopMs', label: 'Wheelhouse slow above', unit: 'ms delay' },
		{ key: 'eventLoopMinutes', label: '… for', unit: 'minutes' },
		{ key: 'snapshotSeconds', label: 'Fleet reads slower than', unit: 'seconds' },
		{ key: 'snapshotMinutes', label: '… for', unit: 'minutes' }
	];

	async function saveSettings(e: SubmitEvent) {
		e.preventDefault();
		busy = 'settings';
		problem = '';
		saved = '';
		try {
			const body = {
				...form,
				logDirs: logDirs
					.split('\n')
					.map((l) => l.trim())
					.filter(Boolean)
			};
			const r = await fetch('/api/soundings/settings', {
				method: 'POST',
				headers: { 'content-type': 'application/json', [SESSION_HEADER]: token() },
				body: JSON.stringify(body)
			});
			const out = (await r.json()) as { settings?: SoundingsSettings; message?: string };
			if (!r.ok || !out.settings) throw new Error(out.message ?? 'Could not save the settings.');
			form = { ...out.settings };
			logDirs = out.settings.logDirs.join('\n');
			view = { ...view, settings: out.settings };
			saved = 'Saved. The next scan uses them.';
		} catch (err) {
			problem = (err as Error).message;
		} finally {
			busy = null;
		}
	}

	const rule: Record<Severity, string> = {
		serious: 'border-l-danger',
		warning: 'border-l-warning',
		info: 'border-l-muted-foreground/40'
	};
	const chip: Record<Severity, string> = {
		serious: 'border-danger/40 bg-danger/5 text-danger',
		warning: 'border-warning/40 bg-warning/5 text-warning',
		info: 'text-muted-foreground'
	};
	const pressure = { normal: 'Normal', warn: 'Under pressure', critical: 'Critical' } as const;
	const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
</script>

<svelte:head><title>Health · Wheelhouse</title></svelte:head>

{#snippet findingRow(f: Finding, isMuted: boolean)}
	<li class="rounded-xl border border-l-4 bg-card p-4 {rule[f.severity]}">
		<div class="flex items-start gap-3">
			<div class="min-w-0 flex-1">
				<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<h3 class="font-medium">{f.title}</h3>
					<span class="rounded-full border px-2 py-0.5 text-xs {chip[f.severity]}"
						>{severityLabel(f.severity)}</span
					>
				</div>
				<p class="mt-1 text-sm break-words text-muted-foreground">{f.detail}</p>
				<p class="mt-1 text-xs text-muted-foreground">
					Since {ago(f.firstSeen, now)} · last seen {ago(f.lastSeen, now)}
				</p>
				<div class="mt-2 flex flex-wrap items-center gap-2">
					{#if f.proposal}
						{@const a = asked[f.id]}
						{#if a?.state === 'sent'}
							<span class="text-xs text-success">{f.proposal.sent}</span>
						{:else}
							<Button
								size="sm"
								variant="outline"
								disabled={a?.state === 'sending'}
								onclick={() => ask(f)}>{f.proposal.label}</Button
							>
						{/if}
						{#if a?.state === 'failed'}<span class="text-xs text-danger">{a.text}</span>{/if}
					{/if}
					<Button
						size="sm"
						variant="ghost"
						class="text-muted-foreground"
						onclick={() => post({ action: isMuted ? 'unmute' : 'mute', id: f.id })}
					>
						{#if isMuted}<Bell />Unmute{:else}<BellOff />Mute{/if}
					</Button>
				</div>
			</div>
		</div>
	</li>
{/snippet}

<main class="px-4 py-6 sm:px-6 lg:px-10">
	<!-- The page reads on one solid sheet; the graph paper shows only in the gutter. -->
	<div class="surface px-5 py-6 sm:px-8 sm:py-8">
		<div class="flex flex-wrap items-end justify-between gap-4">
			<div>
				<h1 class="text-2xl">Health</h1>
				<p class="mt-1 max-w-prose text-sm text-muted-foreground">
					What is running on this computer now, and Soundings’ watch over it and over Wheelhouse
					itself. It only reports: anything it suggests is a request to Firstmate that you send.
				</p>
			</div>
			{#if view.enabled}
				<div class="flex flex-wrap items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={busy !== null || view.scanning}
						onclick={() => post({ action: 'scan' }, 'scan')}
					>
						<RotateCw class={busy === 'scan' || view.scanning ? 'motion-safe:animate-spin' : ''} />
						{busy === 'scan' || view.scanning ? 'Sounding…' : 'Sound now'}
					</Button>
					<Button
						size="sm"
						variant="outline"
						disabled={busy !== null || view.writing || !m}
						onclick={() => post({ action: 'report' }, 'report')}
					>
						<ScrollText />{busy === 'report' || view.writing ? 'Writing…' : 'Write a report'}
					</Button>
				</div>
			{/if}
		</div>

		<div
			class="mt-6 -ml-2.5 no-scrollbar flex gap-1 overflow-x-auto border-b border-hair"
			role="tablist"
			aria-label="Health"
		>
			{#each TABS as t (t)}
				<button
					type="button"
					role="tab"
					id="tab-{t}"
					aria-selected={tab === t}
					aria-controls="panel-{t}"
					class="nav-tab -mb-px shrink-0 cursor-pointer"
					onclick={() => show(t)}
				>
					{TAB_LABEL[t]}{#if t === 'findings' && open.length}<span
							class="ml-1.5 rounded-full bg-muted px-1.5 text-xs tabular-nums">{open.length}</span
						>{:else if t === 'running' && monitor}<span
							class="ml-1.5 rounded-full bg-muted px-1.5 text-xs tabular-nums"
							>{monitor.totals.agents}</span
						>{/if}
				</button>
			{/each}
		</div>
		{#if view.problem}<p class="mt-2 text-sm text-danger" role="alert">{view.problem}</p>{/if}
		{#if problem}<p class="mt-2 text-sm text-danger" role="alert">{problem}</p>{/if}

		<!-- Read once for every tab: Running now and Processes show it, the Overview counts from it. -->
		<MonitorPanel
			section={tab === 'running' ? 'running' : tab === 'processes' ? 'processes' : null}
			longRunningMinutes={view.settings.longRunningMinutes}
			{ports}
			cpuPercent={view.settings.cpuPercent}
			memoryGb={view.settings.processMemoryGb}
			onsnapshot={(s) => (monitor = s)}
		/>

		{#if tab === 'overview'}
			<div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview" data-tab="overview">
				<HealthGlance
					{view}
					{open}
					{monitor}
					longRunningMinutes={view.settings.longRunningMinutes}
				/>
				{#if view.enabled && m}
					<p class="mt-3 text-xs text-muted-foreground" role="status">
						Last sounding {ago(m.at, now)}{#if view.nextScanAt}, next at {clock(
								view.nextScanAt
							)}{/if}.
					</p>
				{/if}

				<!-- What wants a look, and nothing else -->
				<section class="mt-8" aria-labelledby="attention-title">
					<h2 id="attention-title" class="section-label">Needs attention</h2>
					{#if attention.length}
						<ul class="mt-3 space-y-2">
							{#each attention as a, i (i)}
								<li>
									<button
										type="button"
										class="flex w-full cursor-pointer items-start gap-3 rounded-xl border border-l-4 bg-card p-3.5 text-left hover:bg-accent/40 {a.tone ===
										'fail'
											? 'border-l-danger'
											: 'border-l-warning'}"
										onclick={() => show(a.tab)}
									>
										<span class="min-w-0 flex-1">
											<span class="block text-sm font-medium">{a.text}</span>
											<span class="mt-0.5 block truncate text-xs text-muted-foreground"
												>{a.detail}</span
											>
										</span>
										<span class="shrink-0 text-xs text-muted-foreground">{TAB_LABEL[a.tab]} →</span>
									</button>
								</li>
							{/each}
						</ul>
					{:else}
						<p class="mt-3 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
							{monitor || m ? 'Nothing wants a look right now.' : 'Reading this computer…'}
						</p>
					{/if}
				</section>

				{#if latest && view.enabled}
					<section class="mt-8" aria-labelledby="overview-report-title">
						<h2 id="overview-report-title" class="section-label">Latest report</h2>
						<button
							type="button"
							class="mt-3 block w-full cursor-pointer rounded-xl border bg-card p-4 text-left hover:bg-accent/40"
							onclick={() => show('findings')}
						>
							<span class="block text-xs text-muted-foreground">{ago(latest.at, now)}</span>
							<span class="mt-1 block font-title text-lg leading-snug">{latest.headline}</span>
							{#if latest.summary}<span
									class="mt-1 line-clamp-2 block max-w-prose text-sm text-muted-foreground"
									>{latest.summary}</span
								>{/if}
						</button>
					</section>
				{/if}
				{#if !view.enabled}
					<section
						class="mt-10 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed p-5"
						aria-labelledby="soundings-off-title"
					>
						<div class="min-w-0">
							<h2 id="soundings-off-title" class="font-medium">Soundings is off</h2>
							<p class="mt-1 max-w-prose text-sm text-muted-foreground">
								Turn it on to watch this computer and Wheelhouse: crash loops, CPU and memory hogs,
								nearly full disks, ballooning logs and forgotten dev servers, with a short report
								about hourly.
							</p>
						</div>
						<Button size="sm" disabled={busy !== null} onclick={() => setWatch(true)}
							>Turn on Soundings</Button
						>
					</section>
				{/if}
			</div>
		{:else if tab === 'running'}
			<div
				role="tabpanel"
				id="panel-running"
				aria-labelledby="tab-running"
				data-tab="running"
			></div>
		{:else if tab === 'processes'}
			<div
				role="tabpanel"
				id="panel-processes"
				aria-labelledby="tab-processes"
				data-tab="processes"
			>
				<div class="mt-8 grid gap-4 lg:grid-cols-2">
					<!-- This computer -->
					<section class="rounded-xl border bg-card p-5" aria-labelledby="machine-title">
						<h2 id="machine-title" class="section-label">This computer</h2>
						{#if m}
							<dl class="mt-3 space-y-2 text-sm">
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Load (1, 5, 15 min)</dt>
									<dd class="tabular-nums">
										{m.load.map((n) => n.toFixed(1)).join(' · ')}
										<span class="text-muted-foreground">on {m.cpus} cores</span>
									</dd>
								</div>
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Memory</dt>
									<dd class="text-right tabular-nums">
										{m.memory.pressure ? pressure[m.memory.pressure] : '—'}
										{#if m.memory.availableBytes !== null}<span class="text-muted-foreground">
												· {bytes(m.memory.availableBytes)} of {bytes(m.memory.totalBytes)} free</span
											>{/if}
									</dd>
								</div>
								{#if m.memory.swapUsedBytes}
									<div class="flex justify-between gap-3">
										<dt class="text-muted-foreground">Swap in use</dt>
										<dd class="tabular-nums">{bytes(m.memory.swapUsedBytes)}</dd>
									</div>
								{/if}
								{#each m.disks as d (d.mount)}
									{@const free = pct(d.availBytes, d.sizeBytes)}
									<div>
										<div class="flex justify-between gap-3">
											<dt class="text-muted-foreground">Disk {d.mount}</dt>
											<dd
												class="tabular-nums {free < view.settings.diskFreePercent
													? 'text-warning'
													: ''}"
											>
												{bytes(d.availBytes)} free of {bytes(d.sizeBytes)}
											</dd>
										</div>
										<div
											class="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
											aria-hidden="true"
										>
											<div
												class="h-full {free < view.settings.diskFreePercent
													? 'bg-warning'
													: 'bg-sea/70'}"
												style="width: {100 - free}%"
											></div>
										</div>
									</div>
								{/each}
							</dl>

							{#if m.services.length}
								{@const failing = m.services.filter((s) => s.lastExit !== null && s.lastExit !== 0)}
								<p class="mt-4 text-sm text-muted-foreground">
									{m.services.length} background services watched{#if failing.length}, {failing.length}
										last exited with an error{/if}.
								</p>
							{/if}
							{#if m.listeners.some((l) => l.dev)}
								<h3 class="mono-label mt-6">Dev servers listening</h3>
								<ul class="mt-2 space-y-1 text-sm">
									{#each m.listeners.filter((l) => l.dev).slice(0, 8) as l (`${l.pid}:${l.port}`)}
										<li class="flex justify-between gap-3">
											<span>{l.name} <span class="text-muted-foreground">:{l.port}</span></span>
											<span class="text-muted-foreground"
												>{l.ageSeconds !== null ? `up ${span(l.ageSeconds)}` : ''}</span
											>
										</li>
									{/each}
								</ul>
							{/if}
							{#if m.logs.length}
								<h3 class="mono-label mt-6">Largest logs</h3>
								<ul class="mt-2 space-y-1 text-sm">
									{#each m.logs.slice(0, 5) as l (l.path)}
										<li class="flex justify-between gap-3">
											<span class="min-w-0 truncate font-mono text-xs" title={l.path}>{l.path}</span
											>
											<span class="shrink-0 text-muted-foreground tabular-nums"
												>{bytes(l.bytes)}</span
											>
										</li>
									{/each}
								</ul>
							{/if}
							{#if m.gaps.length}
								<p class="mt-4 text-xs text-muted-foreground">
									Could not read {m.gaps.join(', ')}.
								</p>
							{/if}
						{:else}
							<p class="mt-3 text-sm text-muted-foreground">Not scanned yet.</p>
						{/if}
					</section>

					<!-- Wheelhouse itself -->
					<section class="rounded-xl border bg-card p-5" aria-labelledby="self-title">
						<h2 id="self-title" class="section-label">Wheelhouse itself</h2>
						{#if v}
							<dl class="mt-3 space-y-2 text-sm">
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Memory footprint</dt>
									<dd class="tabular-nums">
										{bytes(v.footprintBytes)}
										<span class="text-muted-foreground"
											>· heap after GC {bytes(v.postGcHeapBytes)}</span
										>
									</dd>
								</div>
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Responsiveness (event loop p99)</dt>
									<dd
										class="tabular-nums {v.eventLoopP99Ms > view.settings.eventLoopMs
											? 'text-warning'
											: ''}"
									>
										{v.eventLoopP99Ms} ms
									</dd>
								</div>
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Last fleet read</dt>
									<dd class="tabular-nums">
										{v.lastSnapshotMs === null ? '—' : `${(v.lastSnapshotMs / 1000).toFixed(1)} s`}
									</dd>
								</div>
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Open streams</dt>
									<dd class="tabular-nums">{v.streams}</dd>
								</div>
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Chat followers</dt>
									<dd class="tabular-nums">
										{v.chatFeeds.count}
										<span class="text-muted-foreground"
											>· {v.chatFeeds.listening} in use{#if v.chatFeeds.orphans}, {v.chatFeeds
													.orphans}
												orphaned{/if}</span
										>
									</dd>
								</div>
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Child processes</dt>
									<dd class="tabular-nums">{v.childrenPerMinute} in the last minute</dd>
								</div>
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Running for</dt>
									<dd>{span(v.uptimeSeconds)}</dd>
								</div>
							</dl>
						{/if}

						<h3 class="mono-label mt-6">Page trouble</h3>
						{#if view.signals.length}
							<ul class="mt-2 space-y-2 text-sm">
								{#each view.signals.slice(0, 8) as s, i (i)}
									<li>
										<p class="break-words">
											{s.message}{#if s.count > 1}<span class="text-muted-foreground">
													×{s.count}</span
												>{/if}
										</p>
										<p class="text-xs text-muted-foreground">
											{s.kind} on {s.page} · {ago(s.at, now)}
										</p>
									</li>
								{/each}
							</ul>
						{:else}
							<p class="mt-2 text-sm text-muted-foreground">
								No errors reported by Wheelhouse’s pages.
							</p>
						{/if}
					</section>
				</div>
			</div>
		{:else}
			<div role="tabpanel" id="panel-findings" aria-labelledby="tab-findings" data-tab="findings">
				{#if view.enabled}
					<!-- Open findings -->
					<section class="mt-10" aria-labelledby="findings-title">
						<h2 id="findings-title" class="section-label">Open findings</h2>
						{#if open.length}
							<ul class="mt-3 space-y-3">
								{#each open as f (f.id)}{@render findingRow(f, false)}{/each}
							</ul>
						{:else}
							<p class="mt-3 text-sm text-muted-foreground">Nothing open.</p>
						{/if}
						{#if muted.length}
							<details class="mt-4">
								<summary class="cursor-pointer text-sm text-muted-foreground"
									>Muted ({muted.length})</summary
								>
								<ul class="mt-3 space-y-3">
									{#each muted as f (f.id)}{@render findingRow(f, true)}{/each}
								</ul>
							</details>
						{/if}
					</section>
					<!-- The latest report -->
					<section class="mt-8" aria-labelledby="report-title">
						<h2 id="report-title" class="section-label">Latest report</h2>
						{#if latest}
							<article class="mt-3 rounded-xl border bg-card p-5">
								<p class="text-xs text-muted-foreground">
									{ago(latest.at, now)} · {latest.trigger === 'finding'
										? 'after a new finding'
										: latest.trigger === 'manual'
											? 'asked for'
											: 'regular'}
								</p>
								<h3 class="mt-1 font-title text-xl leading-snug">{latest.headline}</h3>
								{#if latest.summary}<p class="mt-2 max-w-prose text-sm">{latest.summary}</p>{/if}
								{#if latest.items.length}
									<ol class="mt-4 space-y-3">
										{#each latest.items as item, i (i)}
											<li class="border-l-2 border-hair pl-3 text-sm">
												<p class="font-medium">{item.title}</p>
												{#if item.cause}<p class="mt-0.5 text-muted-foreground">
														{item.cause}
													</p>{/if}
												{#if item.fix}<p class="mt-0.5">
														<span class="text-muted-foreground">Suggested:</span>
														{item.fix}
													</p>{/if}
											</li>
										{/each}
									</ol>
								{/if}
							</article>
						{:else}
							<p class="mt-3 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
								No report yet. One is written about every {view.settings.reportMinutes} minutes, or soon
								after something new is found.
							</p>
						{/if}
					</section>
					<!-- History -->
					<section class="mt-8" aria-labelledby="history-title">
						<h2 id="history-title" class="section-label">History</h2>
						{#if older.length || view.cleared.length}
							<div class="mt-3 grid gap-8 lg:grid-cols-2">
								<div>
									<h3 class="mono-label">Earlier reports</h3>
									<ul class="mt-2 space-y-1">
										{#each older as r (r.id)}
											<li>
												<details>
													<summary class="cursor-pointer text-sm">
														<span class="text-muted-foreground tabular-nums">{ago(r.at, now)}</span>
														· {r.headline}
													</summary>
													<div class="mt-2 mb-3 border-l-2 border-hair pl-3 text-sm">
														{#if r.summary}<p>{r.summary}</p>{/if}
														{#each r.items as item, i (i)}
															<p class="mt-2 font-medium">{item.title}</p>
															<p class="text-muted-foreground">{item.cause} {item.fix}</p>
														{/each}
													</div>
												</details>
											</li>
										{:else}
											<li class="text-sm text-muted-foreground">None yet.</li>
										{/each}
									</ul>
								</div>
								<div>
									<h3 class="mono-label">Cleared findings</h3>
									<ul class="mt-2 space-y-1 text-sm">
										{#each view.cleared.slice(0, 12) as f (`${f.id}:${f.closedAt}`)}
											<li class="flex justify-between gap-3">
												<span class="min-w-0 truncate" title={f.detail}>{f.title}</span>
												<span class="shrink-0 text-muted-foreground"
													>cleared {ago(f.closedAt, now)}</span
												>
											</li>
										{:else}
											<li class="text-muted-foreground">None yet.</li>
										{/each}
									</ul>
								</div>
							</div>
						{:else}
							<p class="mt-3 text-sm text-muted-foreground">Nothing yet.</p>
						{/if}
					</section>
				{:else}
					<section
						class="mt-10 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed p-5"
						aria-labelledby="soundings-off-title"
					>
						<div class="min-w-0">
							<h2 id="soundings-off-title" class="font-medium">Soundings is off</h2>
							<p class="mt-1 max-w-prose text-sm text-muted-foreground">
								Turn it on to watch this computer and Wheelhouse: crash loops, CPU and memory hogs,
								nearly full disks, ballooning logs and forgotten dev servers, with a short report
								about hourly.
							</p>
						</div>
						<Button size="sm" disabled={busy !== null} onclick={() => setWatch(true)}
							>Turn on Soundings</Button
						>
					</section>
				{/if}
				<!-- Settings -->
				<section class="mt-10 border-t border-hair pt-6" aria-labelledby="settings-title">
					<details>
						<summary class="cursor-pointer">
							<h2 id="settings-title" class="inline text-base font-semibold">Settings</h2>
							<span class="ml-2 text-sm text-muted-foreground"
								>Soundings on or off, how often, and what counts as a problem</span
							>
						</summary>
						<div
							class="mt-4 flex max-w-3xl items-start justify-between gap-4 rounded-lg border p-4"
						>
							<div class="min-w-0 text-sm">
								<p class="font-medium">Soundings</p>
								<p class="mt-0.5 text-muted-foreground">
									A light scan every few minutes at low priority, plain rules that ring the bell at
									once, and a short AI report about hourly (secrets are masked first). Running now
									is shown either way.
								</p>
							</div>
							<Switch
								checked={view.enabled}
								label="Soundings"
								disabled={busy !== null}
								onchange={(on) => setWatch(on)}
							/>
						</div>
						{#if view.enabled}
							<form class="mt-4 max-w-3xl" onsubmit={saveSettings}>
								<div class="grid gap-x-6 gap-y-3 sm:grid-cols-2">
									{#each FIELDS as field (field.key)}
										<label class="flex items-center justify-between gap-3 text-sm">
											<span class="text-muted-foreground">{field.label}</span>
											<span class="flex items-center gap-2">
												<input
													class="w-24 rounded-md border bg-background px-2 py-1 text-right tabular-nums"
													type="number"
													step={field.step ?? 1}
													bind:value={form[field.key] as number}
													placeholder={String(DEFAULT_SOUNDINGS_SETTINGS[field.key])}
												/>
												<span class="w-28 text-xs text-muted-foreground">{field.unit}</span>
											</span>
										</label>
									{/each}
									<label class="flex items-center justify-between gap-3 text-sm">
										<span class="text-muted-foreground">Report model</span>
										<input
											class="w-52 rounded-md border bg-background px-2 py-1"
											bind:value={form.model}
											placeholder={DEFAULT_SOUNDINGS_SETTINGS.model}
										/>
									</label>
								</div>
								<label class="mt-4 block text-sm">
									<span class="text-muted-foreground"
										>More log folders to watch, one per line (the usual ones are watched already)</span
									>
									<textarea
										class="mt-1 block w-full rounded-md border bg-background px-2 py-1 font-mono text-xs"
										rows="2"
										bind:value={logDirs}
										placeholder="~/my-service/logs"></textarea>
								</label>
								<div class="mt-4 flex items-center gap-3">
									<Button type="submit" size="sm" disabled={busy !== null}>Save settings</Button>
									{#if saved}<span class="text-sm text-success" role="status">{saved}</span>{/if}
								</div>
							</form>
						{/if}
					</details>
				</section>
			</div>
		{/if}
	</div>
</main>
