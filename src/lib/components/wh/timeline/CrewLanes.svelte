<script lang="ts">
	import {
		Check,
		ChevronRight,
		Maximize2,
		Minimize2,
		SquareTerminal,
		Users,
		X as Cross
	} from '@lucide/svelte';
	import { clock } from '$lib/format';
	import {
		crewGist,
		crewModel,
		crewWords,
		running,
		shortSkill,
		sourceWords,
		type AgentActivity,
		type CrewAgent,
		type CrewReport,
		type CrewSkillUse,
		type CrewStep
	} from '$lib/crewstructure';

	/**
	 * The crew inside a task, as the Timeline draws it in the stage where the
	 * first helper joined: a one-line gist that opens into lanes, one lane an
	 * agent under the one that brought it in, with its steps as bars along the
	 * time, a line between lanes for each handoff, result and message, and the
	 * skills each step used. A lane opens a card with that agent's role, its
	 * activity (tool calls, commands, edits, tokens) and its events in plain
	 * words. Narrower than about 400px, the lanes become a nested list. `focus`
	 * (the Crew strand) opens it with the messages between the crew listed.
	 */
	let {
		report,
		at,
		open = $bindable(true),
		focus = false,
		widened = false,
		onwiden,
		onconsole
	}: {
		report: CrewReport;
		/** Where it sits in the Timeline: when the first helper joined. */
		at: string;
		open?: boolean;
		focus?: boolean;
		/** The panel it is in is widened (the home page's task panel). */
		widened?: boolean;
		/** Widen (or narrow) the panel it is in; absent where there is no panel to widen. */
		onwiden?: () => void;
		/** Bring the worker's live console into view. */
		onconsole?: () => void;
	} = $props();

	const f = $derived(report.fold);
	const shown = $derived(open || focus);
	let width = $state(0);
	/** Below this (the card, about 470px of task panel), lanes have no room: a nested list instead. */
	const NARROW = 400;
	const narrow = $derived(width > 0 && width < NARROW);
	let picked = $state<string | null>(null);
	const selected = $derived(f.agents.find((a) => a.id === picked) ?? null);
	let between = $state(false);
	const listed = $derived(between || focus);

	const iso = (ms: number) => new Date(ms).toISOString();
	const time = (ms: number) => clock(iso(ms));
	function span(ms: number): string {
		const m = Math.max(0, Math.round(ms / 60_000));
		if (m < 1) return 'under a minute';
		if (m < 60) return `${m}m`;
		return `${Math.floor(m / 60)}h ${m % 60 ? `${m % 60}m` : ''}`.trim();
	}
	const k = (n: number) =>
		n >= 1_000_000
			? `${(n / 1_000_000).toFixed(1)}M`
			: n >= 1000
				? `${Math.round(n / 1000)}k`
				: `${n}`;

	// The time axis: from the first join to now (while live) or the last event.
	const t0 = $derived(Math.min(...f.agents.map((a) => a.joined)));
	const t1 = $derived(Math.max(report.until, t0 + 60_000));
	const pos = (t: number) => ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * 100;
	const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240, 480].map((m) => m * 60_000);
	const ticks = $derived.by(() => {
		const step = STEPS.find((s) => (t1 - t0) / s <= 5) ?? STEPS.at(-1)!;
		const out: number[] = [];
		for (let t = Math.ceil(t0 / step) * step; t < t1; t += step)
			if ((t1 - t) / (t1 - t0) > 0.1) out.push(t);
		return out;
	});

	const skillsOf = (a: CrewAgent): CrewSkillUse[] => [
		...a.skills,
		...a.steps.flatMap((s) => s.skills)
	];
	const chips = $derived(f.agents.some((a) => skillsOf(a).length));
	/**
	 * Lane height: room for the label's two lines (its name, then its role or
	 * type: 5 + 16 + 1 + 14 + 4px, `.llbl`), and for a row of skill chips under
	 * the bars when any were used.
	 */
	const H = $derived(chips ? 46 : 40);
	const row = $derived(new Map(f.agents.map((a, i) => [a.id, i])));
	const nameOf = (id: string) =>
		id === '*' ? 'everyone' : (f.agents.find((a) => a.id === id)?.name ?? id);

	const stepState = (a: CrewAgent, s: CrewStep) =>
		s.end === null
			? a.left === null
				? 'run'
				: 'skipped'
			: s.outcome === 'failed'
				? 'failed'
				: s.outcome === 'skipped'
					? 'skipped'
					: 'ok';
	const stepEnd = (a: CrewAgent, s: CrewStep) => s.end ?? a.left ?? report.until;
	function stepTip(a: CrewAgent, s: CrewStep): string {
		const st = stepState(a, s);
		return [
			s.title,
			`${time(s.start)}–${s.end === null ? (st === 'run' ? 'now' : '?') : time(s.end)} · ${span(stepEnd(a, s) - s.start)}${st === 'run' ? ' · running' : st === 'failed' ? ' · failed' : ''}`,
			s.summary ?? '',
			s.skills.length ? `Skills: ${s.skills.map((x) => skillWords(x)).join(', ')}` : ''
		]
			.filter(Boolean)
			.join('\n');
	}
	const skillWords = (x: CrewSkillUse) =>
		`${x.skill}${x.via === 'read' ? ' (read its SKILL.md)' : ''}`;

	/** The lane's second line: its role and what it owns, or its type, or (main) its harness and model. */
	function subLine(a: CrewAgent): { role: string | null; rest: string } {
		if (a.role) return { role: a.role, rest: a.owns[0] ?? '' };
		if (a.id === 'main')
			return { role: null, rest: [a.harness ?? 'claude', a.model].filter(Boolean).join(' · ') };
		return { role: null, rest: `${a.type ? `${a.type} · ` : ''}helper` };
	}
	const stateWords = (a: CrewAgent) =>
		a.left !== null
			? a.outcome === 'failed'
				? `failed · ${time(a.left)}`
				: a.outcome === 'stopped'
					? `stopped · ${time(a.left)}`
					: `done · ${time(a.left)}`
			: running(a)
				? report.live
					? 'working'
					: 'unfinished'
				: a.id === 'main'
					? report.live
						? 'working'
						: ''
					: 'waiting';

	// The lines between lanes: from the edge of the sender's bar to the edge of the receiver's.
	const edges = $derived.by(() => {
		let lastX = -99;
		let nudge = 0;
		return f.edges
			.filter((e) => row.has(e.from) && row.has(e.to))
			.sort((a, b) => a.at - b.at)
			.map((e) => {
				const i = row.get(e.from)!;
				const j = row.get(e.to)!;
				const x = pos(e.at);
				nudge = Math.abs(x - lastX) < 0.9 ? Math.min(nudge + 5, 20) : 0;
				lastX = x;
				const down = j > i;
				const top = down ? i * H + 25 : j * H + 25;
				const height = Math.max(down ? j * H + 8 - top : i * H + 8 - top, 6);
				// A handoff that brings its receiver in says what the tree already says: drawn quieter.
				const to = f.agents[j];
				const spawn = e.intent === 'handoff' && Math.abs(to.joined - e.at) < 5_000;
				const verb = {
					handoff: 'handed work to',
					result: 'reported back to',
					ask: 'asked',
					tell: 'told'
				}[e.intent];
				const tip = [
					`${nameOf(e.from)} ${verb} ${nameOf(e.to)} · ${time(e.at)}`,
					e.summary ?? '',
					e.artifacts.join(', ')
				]
					.filter(Boolean)
					.join('\n');
				return { e, x, nudge, top, height, down, spawn, tip };
			});
	});
	const messages = $derived(f.log.filter((e) => e.kind === 'message'));

	function activityLine(a: AgentActivity): string {
		const p = [`${a.tools} tool call${a.tools === 1 ? '' : 's'}`];
		if (a.commands)
			p.push(
				`${a.commands} command${a.commands === 1 ? '' : 's'}${a.commandsFailed ? ` (${a.commandsFailed} failed)` : ''}`
			);
		if (a.edits)
			p.push(
				`${a.edits} edit${a.edits === 1 ? '' : 's'} in ${a.files} file${a.files === 1 ? '' : 's'}`
			);
		for (const m of a.mcp.slice(0, 3))
			p.push(`${m.server} ×${m.calls}${m.failed ? ` (${m.failed} failed)` : ''}`);
		if (a.tokensIn || a.tokensOut) p.push(`${k(a.tokensIn)} in · ${k(a.tokensOut)} out`);
		return p.join(' · ');
	}
	const agentLog = (id: string) =>
		f.log.filter((e) => e.agent === id || (e.kind === 'message' && e.to === id));
	const sources = $derived([...new Set(f.sources.map(sourceWords))].join(' and '));
	const caption = $derived(
		f.crew === 'lead-peer'
			? 'Lead / peer crew'
			: f.crew === 'swarm'
				? 'Swarm'
				: crewModel(f.crew)
					? `${crewModel(f.crew)} crew`
					: 'Crew'
	);
</script>

{#snippet progress(a: CrewAgent)}
	<span class="prog" aria-hidden="true"
		>{#each a.steps as s, n (n)}<i class={stepState(a, s)}></i>{/each}</span
	>
{/snippet}

{#snippet chip(x: CrewSkillUse, a: CrewAgent)}
	{@const off = !!a.given && !a.given.includes(x.skill)}
	<span
		class="chip {off ? 'off' : ''}"
		title="{x.via === 'read' ? 'Read its SKILL.md' : 'Invoked'}: {x.skill} · {time(x.at)}{off
			? `\nNot in ${a.name}’s given skills (advisory)`
			: ''}"
		><b aria-hidden="true">⌁</b>{shortSkill(x.skill)}{#if x.via === 'read'}<span class="opacity-70"
				>&nbsp;· read</span
			>{/if}</span
	>
{/snippet}

{#snippet lanes()}
	<div class="lanes" style="--h:{H}px">
		<div class="axis" aria-hidden="true">
			<span></span>
			<div class="trk">
				{#each ticks as t (t)}<span class="tk" style="left:{pos(t)}%">{time(t)}</span>{/each}
				<span class="tk end" style="left:100%">{report.live ? 'now' : time(report.until)}</span>
			</div>
		</div>
		{#each f.agents as a (a.id)}
			{@const sub = subLine(a)}
			{@const end = a.left ?? report.until}
			<button
				type="button"
				class="lane {picked === a.id ? 'sel' : ''}"
				aria-expanded={picked === a.id}
				aria-label="{a.name}: {stateWords(a) || 'the worker'}. Show what it did"
				data-agent={a.id}
				onclick={() => (picked = picked === a.id ? null : a.id)}
			>
				<span class="llbl" style="padding-left:{12 + a.depth * 6}px">
					<span class="n"
						>{#if a.depth}<span class="tree" aria-hidden="true">{'  '.repeat(a.depth - 1)}└</span
							>{/if}<span class="nm">{a.name}</span>{@render progress(a)}</span
					>
					<span class="s"
						>{#if sub.role}<span class="role">{sub.role}</span>{sub.rest
								? ' · '
								: ''}{/if}{sub.rest}{#if a.folded}
							· +{a.folded} deeper{/if}</span
					>
				</span>
				<span class="trk">
					<span
						class="life"
						style="left:{pos(a.joined)}%;width:{Math.max(pos(end) - pos(a.joined), 0)}%"
					></span>
					<span
						class="jdot"
						style="left:{pos(a.joined)}%"
						title="{a.name} joined at {time(a.joined)}"
					></span>
					{#each a.steps as s, n (n)}
						{@const st = stepState(a, s)}
						<span
							class="bar {st} {st === 'run' && !report.live ? 'still' : ''}"
							style="left:{pos(s.start)}%;width:{Math.max(pos(stepEnd(a, s)) - pos(s.start), 0.6)}%"
							title={stepTip(a, s)}>{s.title}</span
						>
						{#if s.skills.length}
							<span
								class="skl"
								style={pos(s.start) > 62
									? `right:${100 - pos(stepEnd(a, s))}%`
									: `left:${pos(s.start)}%`}
								>{#each s.skills as x, m (m)}{@render chip(x, a)}{/each}</span
							>
						{/if}
					{/each}
					{#if a.skills.length}
						<span class="skl" style="left:{pos(a.skills[0].at)}%"
							>{#each a.skills.slice(0, 4) as x, m (m)}{@render chip(
									x,
									a
								)}{/each}{#if a.skills.length > 4}<span class="chip">+{a.skills.length - 4}</span
								>{/if}</span
						>
					{/if}
					{#if a.left !== null}
						<span
							class="emark {a.outcome === 'failed'
								? 'failed'
								: a.outcome === 'stopped'
									? 'stopped'
									: 'done'}"
							style="left:{pos(a.left)}%"
							title="{a.name} {a.outcome === 'failed' ? 'stopped, failed' : 'finished'} at {time(
								a.left
							)}"
							>{#if a.outcome === 'failed'}<Cross aria-hidden="true" />{:else}<Check
									aria-hidden="true"
								/>{/if}</span
						>
					{:else if report.live && running(a)}
						<span class="pulse" style="left:{pos(report.until)}%"></span>
					{/if}
				</span>
			</button>
		{/each}
		<div class="edges">
			{#if report.live}<span class="nowline" style="left:100%"></span>{/if}
			{#each edges as g, n (n)}
				<span
					class="edge {g.e.intent} {g.down ? 'down' : 'up'} {g.spawn ? 'spawn' : ''}"
					style="left:calc({g.x}% + {g.nudge}px);top:{g.top}px;height:{g.height}px"
					title={g.tip}><span class="tail"></span></span
				>
			{/each}
		</div>
	</div>
{/snippet}

{#snippet list()}
	<ul class="clist">
		{#each f.agents as a (a.id)}
			{@const sub = subLine(a)}
			{@const st = stateWords(a)}
			<li class={picked === a.id ? 'sel' : ''} style="padding-left:{12 + a.depth * 14}px">
				<button
					type="button"
					class="ah"
					aria-expanded={picked === a.id}
					data-agent={a.id}
					onclick={() => (picked = picked === a.id ? null : a.id)}
				>
					{#if a.depth}<span class="font-mono font-normal text-muted-foreground" aria-hidden="true"
							>└</span
						>{/if}<span class="min-w-0 truncate">{a.name}</span>{@render progress(a)}
					{#if st}<span
							class="st {a.outcome === 'failed' ? 'failed' : st === 'working' ? 'working' : ''}"
							>{st}</span
						>{/if}
				</button>
				<p class="as">
					{#if sub.role}<span class="role">{sub.role}</span>{sub.rest ? ' · ' : ''}{/if}{sub.rest}
				</p>
				<ul>
					{#each a.steps as s, n (n)}
						{@const ss = stepState(a, s)}
						<li>
							<span class="mk {ss}" aria-hidden="true"
								>{ss === 'ok' ? '✓' : ss === 'failed' ? '✗' : ss === 'run' ? '●' : '–'}</span
							>
							<span class="tt"
								>{s.title}{#if s.summary}<span class="text-muted-foreground"
										>{` · ${s.summary}`}</span
									>{/if}
								{#each s.skills as x, m (m)}{@render chip(x, a)}{/each}</span
							>
							<time
								>{s.end === null
									? span(stepEnd(a, s) - s.start)
									: `${time(s.start)}–${time(s.end)}`}</time
							>
						</li>
					{/each}
					{#each f.edges.filter((e) => e.from === a.id && (e.intent === 'handoff' || e.intent === 'result')) as e, n (n)}
						<li>
							<span class="mk {e.intent}" aria-hidden="true"
								>{e.intent === 'handoff' ? '→' : '↩'}</span
							>
							<span class="tt"
								>{e.intent === 'handoff' ? 'handed to' : 'back to'}
								{nameOf(e.to)}{#if e.summary}<span class="text-muted-foreground"
										>{` · ${e.summary}`}</span
									>{/if}</span
							>
							<time>{time(e.at)}</time>
						</li>
					{/each}
				</ul>
			</li>
		{/each}
	</ul>
{/snippet}

{#snippet detail(a: CrewAgent)}
	{@const act = report.activity[a.id]}
	{@const used = [...new Set(skillsOf(a).map((x) => x.skill))]}
	{@const unused = (a.given ?? []).filter((g) => !used.includes(g))}
	{@const notGiven = a.given ? used.filter((u) => !a.given!.includes(u)) : []}
	<div class="detail" data-detail={a.id}>
		<div class="dh">
			<b>{a.name}</b>
			<span class="text-muted-foreground"
				>{[a.type, a.model].filter(Boolean).join(' · ')}{a.type || a.model ? ' · ' : ''}{a.left !==
				null
					? `${a.outcome === 'failed' ? 'failed' : a.outcome === 'stopped' ? 'stopped' : 'done'} after ${span(a.left - a.joined)}`
					: running(a) && report.live
						? `working · ${span(report.until - a.joined)}`
						: stateWords(a)}</span
			>
			<button type="button" class="x" onclick={() => (picked = null)}
				>Close<Cross class="size-3" aria-hidden="true" /></button
			>
		</div>
		{#if a.responsibility}<p class="resp">
				<span class="text-gold">{a.role}</span> · {a.responsibility}
			</p>{/if}
		<dl class="kv">
			{#if a.owns.length}<dt>Owns</dt>
				<dd class="font-mono text-xs">{a.owns.join('  ')}</dd>{/if}
			{#if act}<dt>Activity</dt>
				<dd data-activity>{activityLine(act)}</dd>{/if}
			<dt>Skills</dt>
			<dd>
				{#if used.length}{#each skillsOf(a).filter((x, n, all) => all.findIndex((y) => y.skill === x.skill) === n) as x, n (n)}{@render chip(
							x,
							a
						)}
					{/each}{:else}<span class="text-muted-foreground">none used</span>{/if}
				{#each unused as g (g)}<span class="chip unused" title="Given, not used"
						>{shortSkill(g)}</span
					>
				{/each}
				{#if a.given}<p class="mt-1 text-xs text-muted-foreground">
						{#if notGiven.length}Used, not given: {notGiven.map(shortSkill).join(', ')}.
						{/if}{#if unused.length}Given, not used: {unused.map(shortSkill).join(', ')}.
						{/if}Given by {sourceWords(a.source)}; advisory, not enforced.
					</p>{/if}
			</dd>
			<dt>Source</dt>
			<dd class="text-muted-foreground">{sourceWords(a.source)}</dd>
		</dl>
		<ul>
			{#each agentLog(a.id) as ev (ev.id)}
				{@const w = crewWords(f, ev)}
				<li>
					<span class="mk {w.tone}" aria-hidden="true">{w.mark}</span><span>{w.text}</span><time
						>{time(ev.at)}</time
					>
				</li>
			{/each}
		</ul>
		{#if a.id === 'main' && report.live && onconsole}
			<div class="acts">
				<button type="button" onclick={onconsole}
					><SquareTerminal class="size-3.5" aria-hidden="true" />Its live console</button
				>
			</div>
		{/if}
	</div>
{/snippet}

<div class="crew" data-entry="crew">
	<button
		type="button"
		class="touch-target chead group"
		aria-expanded={shown}
		onclick={() => (open = !shown)}
	>
		<Users class="mt-0.5 size-3.5 shrink-0 self-start text-teal" aria-hidden="true" />
		<span class="shrink-0 font-semibold group-hover:underline">Crew</span>
		<span class="g" title={crewGist(f)}>{crewGist(f)}</span>
		<time class="tabular" datetime={at}>{clock(at)}</time>
		<ChevronRight
			class="size-3.5 shrink-0 self-center text-muted-foreground transition-transform {shown
				? 'rotate-90'
				: ''}"
			aria-hidden="true"
		/>
	</button>
	{#if shown}
		<div class="ccard" bind:clientWidth={width}>
			<div class="ccap">
				<span class="sc">{caption}</span>
				<span class="min-w-0 truncate">from {sources}</span>
				<span class="flex-1"></span>
				{#if onwiden && !(narrow && widened)}
					<button type="button" onclick={onwiden} data-crew-widen
						>{#if widened}<Minimize2 class="size-3" aria-hidden="true" />Narrower{:else}<Maximize2
								class="size-3"
								aria-hidden="true"
							/>Wider{/if}</button
					>
				{/if}
			</div>
			{#if narrow}{@render list()}{:else}{@render lanes()}{/if}
			{#if selected}{@render detail(selected)}{/if}
			{#if messages.length}
				<div class="between">
					Between the crew: {f.stats.handoffs} handoff{f.stats.handoffs === 1 ? '' : 's'}, {f.stats
						.results} back{#if f.stats.asks}, {f.stats.asks} question{f.stats.asks === 1
							? ''
							: 's'}{/if}
					{#if !focus}·
						<button
							type="button"
							class="text-sea hover:underline"
							onclick={() => (between = !between)}>{listed ? 'hide' : 'show'}</button
						>{/if}
					{#if listed}
						<ul>
							{#each messages as ev (ev.id)}
								{@const w = crewWords(f, ev)}
								<li>
									<span class="mk {w.tone}" aria-hidden="true">{w.mark}</span><span>{w.text}</span
									><time>{time(ev.at)}</time>
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/if}
			{#if f.dropped}<p class="between">
					{f.dropped} earlier event{f.dropped === 1 ? '' : 's'} not shown.
				</p>{/if}
			{#if !narrow}
				<div class="legend" aria-hidden="true">
					<span><span class="sw ok"></span>step done</span>
					<span><span class="sw run"></span>running</span>
					<span><span class="sw failed"></span>failed</span>
					<span><span class="ln" style="color:var(--gold)"></span>handoff</span>
					<span><span class="ln" style="color:var(--teal)"></span>result back</span>
					<span><span class="ln dotted"></span>ask / tell</span>
					{#if chips}<span><span class="chip"><b>⌁</b>skill</span></span>{/if}
				</div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.crew {
		margin: 0.25rem 0 0.375rem;
	}
	.chead {
		display: flex;
		align-items: baseline;
		gap: 0.625rem;
		width: 100%;
		text-align: left;
		font-size: 0.875rem;
	}
	.chead .g {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 0.75rem;
		color: var(--muted-foreground);
	}
	.chead time {
		flex-shrink: 0;
		font-size: 0.75rem;
		color: var(--muted-foreground);
	}
	.ccard {
		margin-top: 0.5rem;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 0.5rem;
		background: var(--card);
		font-size: 0.8125rem;
	}
	.ccap {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.4375rem 0.75rem;
		border-bottom: 1px solid var(--hair);
		font-size: 0.71875rem;
		color: var(--muted-foreground);
	}
	.ccap .sc {
		flex-shrink: 0;
		font-size: 0.625rem;
		font-weight: 500;
		letter-spacing: 0.14em;
		text-transform: uppercase;
	}
	.ccap button {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.25rem;
	}
	.ccap button:hover {
		color: var(--foreground);
	}

	.lanes {
		--lbl: 9.5rem;
		position: relative;
	}
	@container (min-width: 44rem) {
		.lanes {
			--lbl: 11rem;
		}
	}
	.axis {
		display: grid;
		grid-template-columns: var(--lbl) 1fr;
		height: 22px;
		border-bottom: 1px solid var(--hair);
	}
	.axis .trk {
		position: relative;
		margin-right: 14px;
	}
	.tk {
		position: absolute;
		top: 5px;
		transform: translateX(-50%);
		white-space: nowrap;
		font-family: var(--font-mono);
		font-size: 0.65625rem;
		color: var(--muted-foreground);
	}
	.tk.end {
		transform: translateX(-100%);
		color: var(--teal);
		font-weight: 500;
	}
	.lane {
		display: grid;
		grid-template-columns: var(--lbl) 1fr;
		/* A button centres its content: the lane's one row fills it instead. */
		grid-template-rows: var(--h);
		align-items: start;
		width: 100%;
		padding: 0;
		height: var(--h);
		border-bottom: 1px solid var(--hair);
		text-align: left;
	}
	.lane:hover,
	.lane.sel {
		background: color-mix(in oklab, var(--accent) 60%, transparent);
	}
	.lane.sel {
		box-shadow: inset 2px 0 0 var(--gold);
	}
	.llbl {
		display: flex;
		height: var(--h);
		min-width: 0;
		flex-direction: column;
		gap: 1px;
		overflow: hidden;
		padding: 5px 8px 4px 12px;
		border-right: 1px solid var(--hair);
	}
	.llbl .n {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		gap: 5px;
		overflow: hidden;
		white-space: nowrap;
		font-size: 0.78125rem;
		font-weight: 500;
		line-height: 1rem;
	}
	.llbl .nm {
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tree {
		white-space: pre;
		font-family: var(--font-mono);
		font-weight: 400;
		color: var(--input);
	}
	.llbl .s {
		flex-shrink: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 0.65625rem;
		line-height: 0.875rem;
		color: var(--muted-foreground);
	}
	.role {
		color: var(--gold);
	}
	.prog {
		display: inline-flex;
		flex-shrink: 0;
		gap: 2px;
		margin-left: auto;
		padding-left: 4px;
	}
	.prog i {
		width: 6px;
		height: 2px;
		border-radius: 1px;
		background: var(--input);
	}
	.prog i.ok,
	.prog i.run {
		background: var(--teal);
	}
	.prog i.failed {
		background: var(--danger);
	}
	.lane .trk {
		position: relative;
		height: var(--h);
		margin-right: 14px;
	}
	.life {
		position: absolute;
		top: 16px;
		height: 1px;
		background: var(--input);
	}
	.jdot {
		position: absolute;
		top: 13px;
		width: 7px;
		height: 7px;
		margin-left: -3.5px;
		border-radius: 50%;
		background: var(--muted-foreground);
	}
	.bar {
		position: absolute;
		top: 8px;
		height: 17px;
		min-width: 4px;
		overflow: hidden;
		padding: 0 6px;
		border-radius: 4px;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 0.65625rem;
		line-height: 17px;
		color: var(--foreground);
	}
	.bar.ok,
	.sw.ok {
		background: color-mix(in oklab, var(--teal) 22%, var(--card));
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--teal) 45%, transparent);
	}
	.bar.failed,
	.sw.failed {
		background: color-mix(in oklab, var(--danger) 20%, var(--card));
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--danger) 60%, transparent);
	}
	.bar.run,
	.sw.run {
		background: repeating-linear-gradient(
			-45deg,
			color-mix(in oklab, var(--teal) 34%, var(--card)) 0 6px,
			color-mix(in oklab, var(--teal) 20%, var(--card)) 6px 12px
		);
		box-shadow: inset 0 0 0 1px var(--teal);
	}
	.bar.run {
		border-top-right-radius: 0;
		border-bottom-right-radius: 0;
	}
	.bar.run.still {
		opacity: 0.7;
	}
	.bar.skipped {
		border: 1px dashed var(--input);
		color: var(--muted-foreground);
	}
	.emark {
		position: absolute;
		top: 9px;
		display: grid;
		width: 15px;
		height: 15px;
		margin-left: 3px;
		place-items: center;
		border-radius: 50%;
	}
	.emark :global(svg) {
		width: 9px;
		height: 9px;
		stroke-width: 3.2;
	}
	.emark.done {
		background: var(--teal);
		color: var(--on-accent);
	}
	.emark.stopped {
		background: var(--muted-foreground);
		color: var(--card);
	}
	.emark.failed {
		background: var(--danger);
		color: #fff;
	}
	.pulse {
		position: absolute;
		top: 12px;
		width: 9px;
		height: 9px;
		margin-left: -4.5px;
		border-radius: 50%;
		background: var(--teal);
	}
	@media (prefers-reduced-motion: no-preference) {
		.pulse::after {
			content: '';
			position: absolute;
			inset: -4px;
			border: 2px solid var(--teal);
			border-radius: 50%;
			animation: crew-ping 1.6s ease-out infinite;
		}
		.prog i.run {
			animation: crew-blink 1.4s ease-in-out infinite;
		}
	}
	@keyframes crew-ping {
		from {
			opacity: 0.8;
			transform: scale(0.6);
		}
		to {
			opacity: 0;
			transform: scale(1.6);
		}
	}
	@keyframes crew-blink {
		50% {
			opacity: 0.3;
		}
	}
	.skl {
		position: absolute;
		top: 28px;
		display: flex;
		gap: 3px;
		white-space: nowrap;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 2px 5px 2px 4px;
		border: 1px solid var(--hair);
		border-radius: 3px;
		background: var(--background);
		font-size: 0.625rem;
		line-height: 1;
		color: var(--muted-foreground);
	}
	.chip b {
		font-weight: 400;
		color: var(--gold);
	}
	.chip.off {
		border-color: color-mix(in oklab, var(--warning) 60%, transparent);
	}
	.chip.unused {
		border-style: dashed;
		opacity: 0.6;
	}
	.edges {
		pointer-events: none;
		position: absolute;
		top: 22px;
		right: 14px;
		bottom: 0;
		left: var(--lbl);
	}
	.edge {
		--c: var(--muted-foreground);
		pointer-events: auto;
		position: absolute;
		width: 0;
		cursor: help;
	}
	.edge.handoff {
		--c: var(--gold);
	}
	.edge.result {
		--c: var(--teal);
	}
	.edge::before {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		left: -1px;
		border-left: 1.5px solid var(--c);
	}
	.edge.ask::before,
	.edge.tell::before {
		border-left-style: dotted;
		border-left-width: 2px;
	}
	.edge::after {
		content: '';
		position: absolute;
		left: -4px;
		border-right: 4px solid transparent;
		border-left: 4px solid transparent;
	}
	.edge.down::after {
		bottom: -2px;
		border-top: 6px solid var(--c);
	}
	.edge.up::after {
		top: -2px;
		border-bottom: 6px solid var(--c);
	}
	.tail {
		position: absolute;
		left: -3px;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--c);
	}
	.edge.down .tail {
		top: -3px;
	}
	.edge.up .tail {
		bottom: -3px;
	}
	.edge:hover::before {
		border-left-width: 3px;
	}
	.edge.spawn {
		opacity: 0.45;
	}
	.edge.spawn:hover {
		opacity: 1;
	}
	.nowline {
		position: absolute;
		top: -22px;
		bottom: 0;
		border-left: 1px dashed color-mix(in oklab, var(--teal) 70%, transparent);
	}
	.legend {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 14px;
		padding: 7px 12px;
		border-top: 1px solid var(--hair);
		font-size: 0.6875rem;
		color: var(--muted-foreground);
	}
	.legend > span {
		display: inline-flex;
		align-items: center;
		gap: 5px;
	}
	.sw {
		display: inline-block;
		width: 16px;
		height: 8px;
		border-radius: 2px;
	}
	.ln {
		display: inline-block;
		height: 12px;
		border-left: 1.5px solid;
	}
	.ln.dotted {
		border-left: 2px dotted var(--muted-foreground);
	}
	.between {
		padding: 7px 12px;
		border-top: 1px solid var(--hair);
		color: var(--muted-foreground);
	}
	.between ul,
	.detail ul,
	.clist ul {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 6px 0 0;
	}
	.between li,
	.detail li,
	.clist ul li {
		display: flex;
		align-items: baseline;
		gap: 8px;
		color: color-mix(in oklab, var(--foreground) 85%, transparent);
	}
	.between li time,
	.detail li time,
	.clist li time {
		flex-shrink: 0;
		margin-left: auto;
		padding-left: 8px;
		font-size: 0.71875rem;
		color: var(--muted-foreground);
	}
	.mk {
		width: 0.75rem;
		flex-shrink: 0;
		text-align: center;
		color: var(--muted-foreground);
	}
	.mk.ok,
	.mk.run,
	.mk.result {
		color: var(--teal);
	}
	.mk.failed {
		color: var(--danger);
	}
	.mk.handoff,
	.mk.skill {
		color: var(--gold);
	}
	.detail {
		padding: 10px 12px 12px;
		border-top: 1px solid var(--border);
		background: color-mix(in oklab, var(--accent) 35%, var(--card));
	}
	.dh {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 8px;
	}
	.dh b {
		font-size: 0.875rem;
		font-weight: 600;
	}
	.dh .x {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		margin-left: auto;
		color: var(--muted-foreground);
	}
	.dh .x:hover {
		color: var(--foreground);
	}
	.resp {
		margin-top: 2px;
	}
	.kv {
		display: grid;
		grid-template-columns: 5.75rem 1fr;
		gap: 4px 10px;
		margin-top: 8px;
	}
	.kv dt {
		padding-top: 2px;
		font-size: 0.6875rem;
		letter-spacing: 0.12em;
		text-transform: uppercase;
		color: var(--muted-foreground);
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 14px;
		margin-top: 8px;
	}
	.acts button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		color: var(--sea);
	}
	.acts button:hover {
		text-decoration: underline;
	}
	.clist > li {
		padding-top: 6px;
		padding-right: 12px;
		padding-bottom: 8px;
		border-bottom: 1px solid var(--hair);
	}
	.clist > li:last-child {
		border-bottom: 0;
	}
	.clist > li.sel {
		box-shadow: inset 2px 0 0 var(--gold);
	}
	.ah {
		display: flex;
		width: 100%;
		min-width: 0;
		align-items: center;
		gap: 6px;
		text-align: left;
		font-weight: 500;
	}
	.ah .prog {
		margin-left: 0;
	}
	.ah .st {
		flex-shrink: 0;
		margin-left: auto;
		font-size: 0.71875rem;
		font-weight: 400;
		color: var(--muted-foreground);
	}
	.ah .st.failed {
		color: var(--danger);
	}
	.ah .st.working {
		color: var(--teal);
	}
	.as {
		font-size: 0.6875rem;
		color: var(--muted-foreground);
	}
	.tt {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}
</style>
