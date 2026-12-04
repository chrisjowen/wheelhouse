<script lang="ts">
	/**
	 * The home page's rail, On deck: two gauges (Claude's headroom this week, and
	 * how much of the work in play has nothing failing), then every piece of work
	 * as one line (DeckLine), grouped by whose crew runs it: Firstmate's own, then
	 * each second mate, with its host. A row of crew pills (All, then one per crew,
	 * each with a count; remembered in this browser) narrows the rail to one crew. The lines
	 * sit in tabs, one at a time, each with its count: Needs you (the questions
	 * Firstmate escalated, failed steps, reviews and calls, the workers'
	 * questions Firstmate is handling, then the decisions Firstmate made for the
	 * captain), Under way (with what is up next, folded), Landed (with where
	 * today's time went), and a tab per plugin home.card (such as Harness).
	 * Selecting a task's line slides the task out over the page (TaskSlideout),
	 * and Chat about this mentions it in the message box. The calls Firstmate
	 * escalated are not lines: Needs you draws each in full, the one full copy
	 * of it on screen (ChatDecision; the chat only points here), in the order
	 * they arrived, a new one at the end marked New, and a call the captain saw
	 * that cleared itself stays, saying so, until put away (ClearedCall). The
	 * chat's "With you ›" and the header's unseen count bring one into view. Claude headroom
	 * sits in the header too; the watch report's headline is the rail's description.
	 * Landed and closed work leaves Under way by itself. At the foot, the way on to
	 * the Harbour and the second mates, and Harbour at a glance (see bridge.ts).
	 *
	 * With All hands on (an experimental feature, off by default), the three tabs
	 * become one list, most pressing first (lib/ondeck.ts deckSections): Needs you,
	 * Under way (up next folded in its heading), then Landed, each plugin card a
	 * tab beside it. Each line is led by its crewmember (CrewAvatar: a pixel
	 * pirate posed from its state, jumping while it waits on the captain), the
	 * crew pills by each crew's captain, and while every crew shows a second
	 * mate's lines name it, in place of the crew headings. The chat's All hands
	 * card brings the list forward for a crew.
	 */
	import { Anchor, ArrowRight, Check, ChevronRight, Gauge, Scale, Ship, X } from '@lucide/svelte';
	import { onMount, tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { dev } from '$app/environment';
	import { page } from '$app/state';
	import { currentFleet, currentHealth } from '$lib/client/live.svelte';
	import { fleetFreshness, sampleNoticeInput } from '$lib/notices';
	import { ago } from '$lib/format';
	import { headline } from '$lib/harbour';
	import { placeLabel } from '$lib/matelink';
	import { duration, sumSplits, total } from '$lib/insights';
	import {
		ALL_CREWS,
		OWN_CREW,
		byCrew,
		crewChoice,
		crewsOf,
		deckOf,
		deckSections,
		inCrew,
		shortAge,
		type Crew,
		type DeckLine as Line
	} from '$lib/ondeck';
	import { captainOf } from '$lib/pirates';
	import { inbox } from '$lib/client/inbox.svelte';
	import { escalated, type InboxView } from '$lib/inbox';
	import { stampOut, rise } from '$lib/motion';
	import TimeBar from '$lib/components/wh/insights/TimeBar.svelte';
	import SlotContent from '$lib/components/wh/plugins/SlotContent.svelte';
	import MateHealthPill from '$lib/components/wh/mates/MateHealthPill.svelte';
	import type { SlotEntry } from '$lib/plugins/types';
	import type { Project, RailInsights, SecondMate, TaskSummary } from '$lib/types';
	import CrewAvatar from './CrewAvatar.svelte';
	import DeckLine from './DeckLine.svelte';
	import ChatDecision from './ChatDecision.svelte';
	import ClearedCall from '$lib/components/wh/inbox/ClearedCall.svelte';
	import { calls } from '$lib/client/calls.svelte';
	import { inArrivalOrder } from '$lib/calls';
	import { openDecision } from '$lib/chat/decisions';
	import { slideout } from '$lib/client/slideout.svelte';
	import RingGauge from './Gauge.svelte';
	import { checksShare, glance } from '$lib/bridge';
	import { composerBus } from './bus.svelte';
	import { aliases } from '$lib/client/aliases.svelte';
	import { mateNames } from '$lib/client/matenames.svelte';
	import { projectLabels } from '$lib/projectnames';

	let {
		tasks,
		projects,
		now,
		insights = null,
		scope = null,
		cards = [],
		secondMates = [],
		onClose,
		onChat
	}: {
		tasks: TaskSummary[];
		projects: Project[];
		/** Second mates, local and remote; each is a crew of its own. */
		secondMates?: SecondMate[];
		now: number;
		insights?: RailInsights | null;
		/** The project the rail is scoped to, if any. */
		scope?: string | null;
		/** Plugin home.card entries. */
		cards?: SlotEntry[];
		onClose?: () => void;
		onChat?: () => void;
	} = $props();

	// While reading the fleet is slow, a quiet line says how old this view is
	// (in development, `?notices=slow` shows it).
	const freshness = $derived.by(() => {
		const sample = dev ? page.url.searchParams.get('notices') : null;
		return fleetFreshness(
			sample !== null
				? sampleNoticeInput(sample, now)
				: { connectionLost: false, health: currentHealth(), fleet: currentFleet(), now }
		);
	});

	const inScope = (projectId: string | null) => !scope || projectId === scope;
	const decided = $derived((insights?.decisions ?? []).filter((d) => inScope(d.projectId)));
	const today = $derived(sumSplits((insights?.today ?? []).filter((t) => inScope(t.projectId))));
	const todayTotal = $derived(total(today));
	const todayTasks = $derived((insights?.today ?? []).filter((t) => inScope(t.projectId)).length);
	const share = (k: keyof typeof today) =>
		todayTotal ? Math.round((today[k] / todayTotal) * 100) : 0;
	const allowance = $derived(insights?.allowance ?? null);

	// The open questions Firstmate escalated; with no inbox, held work keeps its own line.
	const seed = $derived(page.data.inbox as InboxView | undefined);
	const inboxView = $derived(inbox.view(seed));
	const decisions = $derived(
		inboxView?.available
			? { shown: inbox.shown(now, seed).shown.filter(escalated), all: inboxView.cards }
			: null
	);
	const deck = $derived(deckOf(tasks, now, decisions, scope));

	// ---- crews: Firstmate's own, then each second mate (in a project's rail, those with work in it) ----
	const lines = $derived([
		...deck.needs,
		...deck.withFirstmate,
		...deck.under,
		...deck.next,
		...deck.landed
	]);
	const mates = $derived(
		scope ? secondMates.filter((m) => lines.some((l) => l.crew === m.id)) : secondMates
	);
	const crews = $derived(crewsOf(mates, lines, mateNames.names));
	const CREW_KEY = 'wheelhouse-rail-crew';
	let savedCrew = $state<string | null>(null);
	const crew = $derived(crewChoice(savedCrew, crews));
	function pickCrew(id: string) {
		savedCrew = id;
		try {
			localStorage.setItem(CREW_KEY, id);
		} catch {
			// storage unavailable: the choice lasts for this page only
		}
	}
	function moveCrew(e: KeyboardEvent) {
		if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
		e.preventDefault();
		const ids = [ALL_CREWS, ...crews.map((c) => c.id)];
		const i = ids.indexOf(crew);
		const n =
			e.key === 'Home'
				? 0
				: e.key === 'End'
					? ids.length - 1
					: (i + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length;
		pickCrew(ids[n]);
		document.getElementById(crewDomId(ids[n]))?.focus();
	}
	const crewDomId = (id: string) => `rail-crew-${id.replace(/[^\w-]/g, '-')}`;
	const mine = (lines: Line[]) => lines.filter((l) => inCrew(crew, l.crew));
	const inPlay = (id: string) =>
		[...deck.needs, ...deck.withFirstmate, ...deck.under].filter((l) => inCrew(id, l.crew)).length;
	const forYou = (id: string) => deck.needs.filter((l) => inCrew(id, l.crew)).length;

	// ---- tabs: one list at a time; the tab picked is remembered in this browser ----
	// With All hands on, one list ('deck') in place of the three, with each plugin card a tab beside it.
	const allHands = $derived(!!(page.data.features as { allHands?: boolean } | undefined)?.allHands);
	const sections = $derived(deckSections(deck, crew));
	const TAB_KEY = 'wheelhouse-rail-tab';
	const tabs = $derived([
		...(allHands
			? [{ id: 'deck', label: 'All hands', count: sections[0].count, strong: true }]
			: [
					{ id: 'under', label: 'Under way', count: mine(deck.under).length, strong: false },
					{ id: 'needs', label: 'Needs you', count: mine(deck.needs).length, strong: true },
					{ id: 'landed', label: 'Landed', count: mine(deck.landed).length, strong: false }
				]),
		...cards.map((e) => ({ id: e.key, label: e.title, count: e.badge ?? 0, strong: false }))
	]);
	let picked = $state('under');
	const tab = $derived(tabs.some((t) => t.id === picked) ? picked : allHands ? 'deck' : 'under');
	/** The tabs show unless All hands' one list stands alone. */
	const tabbed = $derived(!allHands || tabs.length > 1);
	const plugin = $derived(cards.find((e) => e.key === tab) ?? null);
	onMount(() => {
		aliases.load();
		try {
			picked = localStorage.getItem(TAB_KEY) || 'under';
			savedCrew = localStorage.getItem(CREW_KEY);
		} catch {
			// storage unavailable: start on Under way, every crew
		}
	});
	function pickTab(id: string) {
		picked = id;
		try {
			localStorage.setItem(TAB_KEY, id);
		} catch {
			// storage unavailable: the tab lasts for this page only
		}
	}
	function moveTab(e: KeyboardEvent) {
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		e.preventDefault();
		const i = tabs.findIndex((t) => t.id === tab);
		const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
		pickTab(next.id);
		document.getElementById(`rail-tab-${next.id}`)?.focus();
	}

	// ---- lines ----
	let showQueued = $state(false);
	const opened = new SvelteSet<string>();
	function toggle(key: string) {
		if (opened.has(key)) opened.delete(key);
		else opened.add(key);
	}
	// Needs you's calls are cards of their own, oldest first, with those seen that cleared themselves.
	const callCards = $derived(
		inArrivalOrder([
			...mine(deck.needs).flatMap((l) => (l.kind === 'decision' ? [l.card] : [])),
			...calls.cleared.filter((c) => inScope(c.card.projectId)).map((c) => c.card)
		])
	);
	const clearedOf = (id: string) => calls.cleared.find((c) => c.card.id === id) ?? null;
	const needsDecisions = $derived(callCards.length);
	let panel = $state<HTMLElement | null>(null);
	// The chat's "With you ›" or the header's unseen count: Needs you, with that call in view.
	$effect(() => {
		const id = calls.jump;
		if (!id) return;
		if (!deck.needs.some((l) => l.kind === 'decision' && l.card.id === id)) return;
		calls.jump = null;
		if (!mine(deck.needs).some((l) => l.kind === 'decision' && l.card.id === id))
			pickCrew(ALL_CREWS);
		pickTab(allHands ? 'deck' : 'needs');
		void tick().then(() => {
			const el = panel?.querySelector<HTMLElement>(`[data-rail-call="${CSS.escape(id)}"]`);
			if (!el || !panel) return;
			const top = el.getBoundingClientRect().top - panel.getBoundingClientRect().top;
			panel.scrollTo({ top: panel.scrollTop + top - 12, behavior: 'smooth' });
			el.animate([{ boxShadow: '0 0 0 3px var(--gold)' }, { boxShadow: '0 0 0 0 transparent' }], {
				duration: 1400
			});
		});
	});
	const tabLines = $derived(
		tab === 'needs'
			? [...deck.needs, ...deck.withFirstmate].filter((l) => l.kind !== 'decision')
			: tab === 'under'
				? [...deck.under, ...(showQueued ? deck.next : [])]
				: tab === 'landed'
					? deck.landed
					: []
	);
	const groups = $derived(byCrew(tabLines, crews, crew));
	const queuedHere = $derived(mine(deck.next).length);
	const ownCrewShown = $derived(crew === ALL_CREWS || crew === OWN_CREW);

	// ---- All hands (Settings → Experimental): one list led by the crew ----
	// The chat's All hands card: the list brought forward for a crew (or every crew), from its top.
	$effect(() => {
		const muster = calls.muster;
		if (muster === null) return;
		calls.muster = null;
		pickCrew(muster === ALL_CREWS || crews.some((c) => c.id === muster) ? muster : ALL_CREWS);
		pickTab('deck');
		void tick().then(() => {
			if (!panel) return;
			panel.scrollTo({ top: 0, behavior: 'smooth' });
			panel.animate(
				[{ boxShadow: 'inset 0 0 0 2px var(--gold)' }, { boxShadow: 'inset 0 0 0 0 transparent' }],
				{
					duration: 1400
				}
			);
		});
	});
	/** A section's lines as drawn: Needs you's calls are cards of their own; up next only when unfolded. */
	const drawn = (s: (typeof sections)[number]) =>
		s.id === 'needs'
			? s.lines.filter((l) => l.kind !== 'decision')
			: showQueued
				? [...s.lines, ...s.next]
				: s.lines;
	const crewById = $derived(new Map(crews.map((c) => [c.id, c])));
	const placeOf = (c: Crew) =>
		c.mate ? (c.mate.where === 'remote' ? placeLabel(c.mate.host) : 'on this computer') : null;
	/** A second mate's line names its crew while every crew shows. */
	function crewTag(l: Line) {
		if (crew !== ALL_CREWS || l.crew === OWN_CREW || crews.length < 2) return null;
		const c = crewById.get(l.crew);
		if (!c) return null;
		const place = placeOf(c);
		return { label: c.short, title: place ? `${c.label}, ${place}` : c.label };
	}
	/** The second mate picked, if one is: how it is, above its lines. */
	const pickedMate = $derived(crewById.get(crew)?.mate ?? null);

	// Up and down move between lines; Home and End jump to the first and last.
	function moveLine(e: KeyboardEvent) {
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
		const list = e.currentTarget as HTMLElement;
		const lines = [...list.querySelectorAll<HTMLElement>('[data-deck-line]')];
		const i = lines.indexOf(document.activeElement as HTMLElement);
		if (i < 0) return;
		e.preventDefault();
		const n =
			e.key === 'Home'
				? 0
				: e.key === 'End'
					? lines.length - 1
					: Math.max(0, Math.min(lines.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
		lines[n]?.focus();
	}

	const projectName = (id: string | null) =>
		!id || id === 'unassigned' ? null : (projects.find((p) => p.id === id)?.name ?? id);
	// Tags carry the short name: a friendly name, else the part after a shared prefix.
	const labels = $derived(projectLabels(projects, aliases.names));
	function projectOf(l: Line) {
		const id = l.kind === 'task' ? l.task.projectId : l.card.projectId;
		const name = projectName(id);
		return name ? { name, tag: labels.get(id!)?.label ?? name } : null;
	}

	// The task slid out over the page, if one is (drawn by the layout, for every page).
	const slid = $derived(slideout.taskId);

	function chat(t: TaskSummary) {
		composerBus.pending = {
			kind: 'task',
			id: t.id,
			title: t.shortTitle,
			project: projectName(t.projectId),
			url: null
		};
		onChat?.();
	}
	// ---- the gauges and Harbour at a glance ----
	// The headroom gauge reads the week's window (else the first), as left until it resets.
	const week = $derived(
		allowance?.state === 'ok'
			? (allowance.windows.find((w) => /week/i.test(w.label)) ?? allowance.windows[0] ?? null)
			: null
	);
	const scopedTasks = $derived(tasks.filter((t) => inScope(t.projectId)));
	const checks = $derived(checksShare(scopedTasks));
	const fleetGlance = $derived(
		glance(
			projects.filter((p) => inScope(p.id) && p.id !== 'unassigned'),
			tasks
		)
	);

	const EMPTY: Record<string, string> = {
		needs: 'Nothing needs you right now.',
		under: 'Nothing under way.',
		landed: 'Nothing landed in the last day.'
	};
</script>

<!-- One crew's heading: who runs the work and where; selecting it shows only that crew. -->
{#snippet crewHead(c: Crew, n: number)}
	<h3 class="mt-3 mb-0.5 first:mt-0" data-crew={c.id}>
		<button
			type="button"
			class="flex h-6 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-xs focus-visible:outline-2 focus-visible:outline-ring {crew ===
			c.id
				? 'cursor-default'
				: 'cursor-pointer hover:bg-muted/50'}"
			aria-label="{c.label}{c.mate
				? `, ${c.mate.where === 'remote' ? placeLabel(c.mate.host) : 'on this computer'}`
				: ''}: {n}{crew === c.id ? '' : '. Show only this crew'}"
			onclick={() => pickCrew(c.id)}
		>
			{#if c.id !== OWN_CREW}
				<Ship class="size-3.5 shrink-0 text-brass" aria-hidden="true" />
				<span class="shrink-0 font-medium text-brass" title={c.id}>{c.label}</span>
				{#if c.mate}<span class="min-w-0 truncate text-muted-foreground"
						>{c.mate.where === 'remote' ? placeLabel(c.mate.host) : 'on this computer'}</span
					>{/if}
			{:else}
				<Anchor class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<span class="shrink-0 font-medium text-foreground">{c.label}</span>
			{/if}
			<span class="shrink-0 text-muted-foreground tabular-nums">{n}</span>
			<span class="min-w-2 flex-1 border-t border-hair" aria-hidden="true"></span>
			{#if c.mate && (c.mate.health.online !== 'online' || c.mate.health.cached)}<MateHealthPill
					health={c.mate.health}
				/>{/if}
		</button>
	</h3>
	{#if c.mate && crew === c.id}
		<p
			class="mb-1 flex items-center gap-2 px-1.5 text-xs text-muted-foreground"
			data-second-mate={c.mate.id}
		>
			<MateHealthPill health={c.mate.health} />
			<span class="min-w-0 truncate" title={c.mate.lastReport?.text}
				>{c.mate.stateLabel}{c.mate.queued.length ? ` · ${c.mate.queued.length} queued` : ''}{c.mate
					.lastReport
					? ` · “${c.mate.lastReport.text}”`
					: ''}</span
			>
			<a
				href="/second-mates#mate-{encodeURIComponent(c.mate.id)}"
				class="ml-auto shrink-0 hover:text-foreground hover:underline">More</a
			>
		</p>
	{/if}
{/snippet}

<!-- The second mate picked: how it is and what it last said, with the way to more. -->
{#snippet mateNote(m: SecondMate)}
	<p
		class="mb-2 flex items-center gap-2 px-1.5 text-xs text-muted-foreground"
		data-second-mate={m.id}
	>
		<MateHealthPill health={m.health} />
		<span class="min-w-0 truncate" title={m.lastReport?.text}
			>{m.where === 'remote' ? placeLabel(m.host) : 'On this computer'} · {m.stateLabel}{m.queued
				.length
				? ` · ${m.queued.length} queued`
				: ''}{m.lastReport ? ` · “${m.lastReport.text}”` : ''}</span
		>
		<a
			href="/second-mates#mate-{encodeURIComponent(m.id)}"
			class="ml-auto shrink-0 hover:text-foreground hover:underline">More</a
		>
	</p>
{/snippet}

<aside
	class="flex h-full min-h-0 flex-col"
	aria-label="Tasks and decisions"
	aria-describedby="rail-headline"
>
	<p id="rail-headline" class="sr-only">{headline(deck.h)}</p>
	<div class="flex h-16 shrink-0 items-center gap-2 border-b px-5 text-sm">
		<span class="font-title text-[2.15rem] leading-none">On <em class="text-gold">deck</em></span>
		{#if allowance?.state === 'ok' && allowance.windows.length}
			<a
				href="/headroom"
				class="ml-auto flex min-w-0 flex-col items-end rounded-md px-1.5 py-1 text-xs leading-tight text-muted-foreground hover:bg-muted hover:text-foreground max-md:min-h-11 max-md:justify-center"
				title="Claude headroom: {allowance.windows
					.slice(0, 2)
					.map((w) => `${w.label} ${w.percentLeft}% left`)
					.join(', ')}{insights?.atRisk
					? `. ${insights.atRisk.label} may run out before it resets.`
					: ''}"
				data-headroom
			>
				<span class="sr-only">Claude headroom:</span>
				{#each allowance.windows.slice(0, 2) as w (w.id)}
					<span
						class="whitespace-nowrap tabular-nums {w.atRisk
							? 'font-medium text-warning'
							: w.id === week?.id
								? 'text-gold'
								: ''}"
						>{w.label}
						<b class="font-semibold {w.id === week?.id ? '' : 'text-foreground'}"
							>{w.percentLeft}%</b
						> left</span
					>
				{/each}
			</a>
		{:else if allowance?.state === 'connect'}
			<a
				href="/headroom"
				class="ml-auto flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
				title="Connect your Claude usage to see what is left"
				><Gauge class="size-3.5" aria-hidden="true" />Connect usage</a
			>
		{/if}
		{#if onClose}
			<button
				class="-mr-2 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground {allowance?.state ===
					'ok' || allowance?.state === 'connect'
					? ''
					: 'ml-auto'}"
				aria-label="Close"
				onclick={onClose}><X class="size-4" /></button
			>
		{/if}
	</div>

	<!-- The gauges: Claude's headroom this week, and how much of the work in play has nothing failing. -->
	<div class="grid shrink-0 grid-cols-2 gap-2.5 px-4 pt-4" data-gauges>
		<a
			href="/headroom"
			class="gauge-card"
			aria-label={week
				? `Claude headroom: ${week.label}, ${week.percentLeft}% left`
				: 'Claude headroom: not read yet'}
		>
			<RingGauge value={week?.percentLeft ?? null} tone="gold" />
			<span class="min-w-0">
				<span class="block font-semibold">{week?.label ?? 'Headroom'}</span>
				<span class="block text-xs leading-snug text-muted-foreground"
					>{week
						? 'Of Claude’s allowance left until it resets'
						: allowance?.state === 'connect'
							? 'Connect your Claude usage to see it'
							: 'Claude’s limits are not read yet'}</span
				>
			</span>
		</a>
		<a
			href={scope ? `/projects/${encodeURIComponent(scope)}` : '/harbour'}
			class="gauge-card"
			aria-label="Checks: {checks.percent}% of the work in play has nothing failing{checks.failing
				? `, ${checks.failing} failing`
				: ''}"
		>
			<RingGauge value={checks.percent} tone="teal" />
			<span class="min-w-0">
				<span class="block font-semibold">Checks</span>
				<span class="block text-xs leading-snug text-muted-foreground"
					>{checks.failing
						? `${checks.failing} of ${checks.inPlay} in play failing`
						: checks.inPlay
							? `Nothing failing across ${checks.inPlay} in play`
							: 'Nothing in play'}</span
				>
			</span>
		</a>
	</div>

	{#if crews.length > 1}
		<!-- Whose work: All, Firstmate's own crew, then each second mate. A gold count is what waits on you. -->
		<div class="shrink-0 px-4 pt-4">
			<div
				class="flex flex-wrap gap-2 text-[0.9rem]"
				role="radiogroup"
				aria-label="Whose work"
				tabindex="-1"
				onkeydown={moveCrew}
			>
				{#each [{ id: ALL_CREWS, label: 'All', short: 'All', mate: null }, ...crews] as c (c.id)}
					{@const n = inPlay(c.id)}
					{@const you = forYou(c.id)}
					<button
						type="button"
						id={crewDomId(c.id)}
						role="radio"
						aria-checked={crew === c.id}
						tabindex={crew === c.id ? 0 : -1}
						class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring {crew ===
						c.id
							? 'border-foreground bg-foreground font-medium text-background'
							: 'text-foreground/85 hover:border-foreground/40 hover:text-foreground'}"
						title="{c.label}{c.mate && c.label !== c.id ? ` (${c.id})` : ''}{c.mate?.host
							? ` ${placeLabel(c.mate.host)}`
							: ''}: {n} in play{you ? `, ${you} waiting on you` : ''}"
						onclick={() => pickCrew(c.id)}
					>
						{#if allHands && c.id !== ALL_CREWS}<CrewAvatar
								look={captainOf(c.id)}
								pose="idle"
								face
								class="-my-1 -ml-1.5 h-[1.15rem] w-5"
							/>{:else if c.id !== OWN_CREW && c.id !== ALL_CREWS}<Ship
								class="size-3 shrink-0 text-brass"
								aria-hidden="true"
							/>{:else if c.id === OWN_CREW}<Anchor
								class="size-3 shrink-0"
								aria-hidden="true"
							/>{/if}
						<span>{c.short}</span>
						<span class="sr-only">: {n} in play{you ? `, ${you} waiting on you` : ''}</span>
						<span
							class="shrink-0 font-mono text-[0.75rem] tabular-nums {you
								? 'rounded-full bg-sea px-[5px] font-semibold text-on-accent'
								: 'opacity-70'}"
							aria-hidden="true">{you || n}</span
						>
					</button>
				{/each}
			</div>
		</div>
	{/if}

	{#if tabbed}<div
			class="mt-3 no-scrollbar flex shrink-0 gap-5 overflow-x-auto border-b px-4"
			role="tablist"
			aria-label="On deck"
			tabindex="-1"
			onkeydown={moveTab}
		>
			{#each tabs as t (t.id)}
				<button
					id="rail-tab-{t.id}"
					role="tab"
					aria-selected={tab === t.id}
					aria-controls="rail-panel"
					tabindex={tab === t.id ? 0 : -1}
					class="-mb-px flex shrink-0 cursor-pointer items-center gap-1.5 border-b-[2.5px] px-0.5 py-2.5 text-base whitespace-nowrap transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-ring {tab ===
					t.id
						? 'border-gold font-semibold text-foreground'
						: 'border-transparent text-muted-foreground hover:text-foreground'}"
					onclick={() => pickTab(t.id)}
					>{t.label}{#if t.count}<span
							class="tabular rounded-full px-1.5 text-xs leading-4 font-semibold {t.strong
								? 'bg-sea text-on-accent'
								: 'bg-muted text-muted-foreground'}">{t.count}</span
						>{/if}</button
				>
			{/each}
		</div>{:else}<div class="mt-3 shrink-0 border-b" aria-hidden="true"></div>{/if}

	{#if freshness}
		<p
			class="shrink-0 truncate px-4 pt-2 text-xs text-muted-foreground"
			title={freshness.text}
			data-fleet-freshness
		>
			{freshness.label}<span class="sr-only">. {freshness.text}</span>
		</p>
	{/if}

	<div
		id="rail-panel"
		role={tabbed ? 'tabpanel' : undefined}
		aria-labelledby={tabbed ? `rail-tab-${tab}` : undefined}
		aria-label={tabbed ? undefined : 'All hands'}
		class="no-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-3"
		bind:this={panel}
	>
		{#if plugin}
			<div class="px-1.5" data-slot="home.card"><SlotContent entry={plugin} {now} /></div>
		{:else if allHands}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div onkeydown={moveLine}>
				{#if pickedMate}{@render mateNote(pickedMate)}{/if}
				{#each sections as s (s.id)}
					{@const rows = drawn(s)}
					<section class="mb-4" aria-labelledby="deck-head-{s.id}" data-deck-section={s.id}>
						<h3
							id="deck-head-{s.id}"
							class="flex h-7 items-center gap-2 px-1.5 text-[0.75rem] font-semibold tracking-[0.08em] uppercase {s.id ===
								'needs' && s.count
								? 'text-sea'
								: 'text-muted-foreground'}"
						>
							{s.label}<span class="font-mono font-normal tracking-normal tabular-nums"
								>{s.count}</span
							>
							<span class="min-w-2 flex-1 border-t border-hair" aria-hidden="true"></span>
							{#if s.id === 'under' && s.next.length}
								<button
									type="button"
									class="-mr-1.5 flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-1 text-xs font-normal tracking-normal whitespace-nowrap normal-case hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring max-md:min-h-11 max-md:text-sm"
									aria-expanded={showQueued}
									onclick={() => (showQueued = !showQueued)}
									><ChevronRight
										class="size-3.5 transition-transform {showQueued ? 'rotate-90' : ''}"
										aria-hidden="true"
									/>Up next · {s.next.length}</button
								>
							{/if}
						</h3>
						{#if s.id === 'needs' && needsDecisions}
							<div class="mb-3 flex flex-col gap-3" data-needs-decisions>
								{#each callCards as c (c.id)}
									{@const gone = clearedOf(c.id)}
									<div class="rounded-lg" data-rail-call={c.id} in:rise>
										{#if gone}
											<ClearedCall cleared={gone} project={projectName(c.projectId)} />
										{:else}
											<ChatDecision
												decision={openDecision(c)}
												project={projectName(c.projectId)}
												{now}
												variant="rail"
												onRetry={() => {}}
												onDismiss={() => {}}
											/>
										{/if}
									</div>
								{/each}
							</div>
						{/if}
						{#if rows.length}
							<ul>
								{#each rows as l (l.key)}
									<li
										in:rise
										out:stampOut={{
											word: l.kind === 'decision' ? inbox.stampFor(l.card.id) : null
										}}
									>
										<DeckLine
											line={l}
											{now}
											open={opened.has(l.key)}
											project={projectOf(l)}
											crew={crewTag(l)}
											crewLook
											dim={l.kind === 'task' &&
												(l.task.status === 'queued' || l.task.status === 'landed')}
											selected={l.kind === 'task' && l.task.id === slid}
											onToggle={() => toggle(l.key)}
											onOpen={(t) => slideout.openTask(t.id)}
											onChat={chat}
										/>
									</li>
								{/each}
							</ul>
						{:else if !(s.id === 'needs' && needsDecisions)}
							<p class="flex items-center gap-2 px-1.5 py-1 text-sm text-muted-foreground">
								{#if s.id === 'needs'}<Check
										class="size-4 text-success"
										aria-hidden="true"
									/>{/if}{EMPTY[s.id]}
							</p>
						{/if}

						{#if s.id === 'needs' && decided.length && ownCrewShown}
							<div class="mt-4 mb-0.5 flex items-center gap-2 px-1.5 text-xs">
								<h4 class="flex items-center gap-1.5 font-medium text-muted-foreground">
									<Scale class="size-3.5" aria-hidden="true" />Decided for you
								</h4>
								<span class="flex-1 border-t border-hair" aria-hidden="true"></span>
								<a href="/decisions" class="text-muted-foreground hover:text-foreground">See all</a>
							</div>
							<ul>
								{#each decided.slice(0, 3) as d (d.id)}
									<li>
										<a
											href="/decisions#{d.id}"
											class="flex h-8 items-center gap-2 rounded-md px-1.5 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
											title={d.question}
										>
											<span class="min-w-0 flex-1 truncate text-[0.875rem] text-muted-foreground"
												>{d.taskTitle}</span
											>
											<span class="shrink-0 text-xs font-medium">{d.verdict}</span>
											<span
												class="w-7 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
												title={ago(d.decidedAt, now)}>{shortAge(d.decidedAt, now)}</span
											>
										</a>
									</li>
								{/each}
							</ul>
						{/if}

						{#if s.id === 'landed' && todayTotal > 0 && ownCrewShown}
							<a href="/time" class="mt-3 block rounded-md px-1.5 py-1 hover:bg-muted/50">
								<span class="block text-xs text-muted-foreground"
									><span class="font-medium text-foreground">{duration(todayTotal)}</span>
									of crew time today on {todayTasks}
									{todayTasks === 1 ? 'task' : 'tasks'}</span
								>
								<span class="mt-1.5 block"><TimeBar seconds={today} label="Today" /></span>
								<span class="mt-1.5 block text-xs text-muted-foreground"
									>{share('build')}% building · {share('review')}% automated review · {share(
										'captain'
									)}% waiting on you</span
								>
							</a>
						{/if}
					</section>
				{/each}
			</div>
		{:else}
			{#if tab === 'under' && queuedHere}
				<button
					type="button"
					class="float-right -mt-1 ml-2 flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-1 text-xs whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring max-md:float-none max-md:mt-0 max-md:ml-auto max-md:min-h-11 max-md:text-sm"
					aria-expanded={showQueued}
					onclick={() => (showQueued = !showQueued)}
					><ChevronRight
						class="size-3.5 transition-transform {showQueued ? 'rotate-90' : ''}"
						aria-hidden="true"
					/>Up next · {queuedHere}</button
				>
			{/if}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div onkeydown={moveLine}>
				{#if tab === 'needs' && needsDecisions}
					<div class="mb-3 flex flex-col gap-3" data-needs-decisions>
						{#each callCards as c (c.id)}
							{@const gone = clearedOf(c.id)}
							<div class="rounded-lg" data-rail-call={c.id} in:rise>
								{#if gone}
									<ClearedCall cleared={gone} project={projectName(c.projectId)} />
								{:else}
									<ChatDecision
										decision={openDecision(c)}
										project={projectName(c.projectId)}
										{now}
										variant="rail"
										onRetry={() => {}}
										onDismiss={() => {}}
									/>
								{/if}
							</div>
						{/each}
					</div>
				{/if}
				{#each groups as g (g.crew.id)}
					<section aria-label={g.crew.label} data-crew-group={g.crew.id}>
						{#if crews.length > 1}{@render crewHead(g.crew, g.lines.length)}{/if}
						{#if g.lines.length}
							<ul>
								{#each g.lines as l (l.key)}
									<li
										in:rise
										out:stampOut={{
											word: l.kind === 'decision' ? inbox.stampFor(l.card.id) : null
										}}
									>
										<DeckLine
											line={l}
											{now}
											open={opened.has(l.key)}
											project={projectOf(l)}
											dim={l.kind === 'task' &&
												(l.task.status === 'queued' || l.task.status === 'landed')}
											selected={l.kind === 'task' && l.task.id === slid}
											onToggle={() => toggle(l.key)}
											onOpen={(t) => slideout.openTask(t.id)}
											onChat={chat}
										/>
									</li>
								{/each}
							</ul>
						{:else if !(tab === 'needs' && needsDecisions)}
							<p class="px-1.5 py-1 text-xs text-muted-foreground">{EMPTY[tab]}</p>
						{/if}
					</section>
				{:else}
					{#if !(tab === 'needs' && needsDecisions)}<p
							class="flex items-center gap-2 px-1.5 py-1 text-sm text-muted-foreground"
						>
							{#if tab === 'needs'}<Check
									class="size-4 text-success"
									aria-hidden="true"
								/>{/if}{EMPTY[tab]}
						</p>{/if}
				{/each}
			</div>

			{#if tab === 'needs' && decided.length && ownCrewShown}
				<div class="mt-4 mb-0.5 flex items-center gap-2 px-1.5 text-xs">
					<h3 class="flex items-center gap-1.5 font-medium text-muted-foreground">
						<Scale class="size-3.5" aria-hidden="true" />Decided for you
					</h3>
					<span class="flex-1 border-t border-hair" aria-hidden="true"></span>
					<a href="/decisions" class="text-muted-foreground hover:text-foreground">See all</a>
				</div>
				<ul>
					{#each decided.slice(0, 3) as d (d.id)}
						<li>
							<a
								href="/decisions#{d.id}"
								class="flex h-8 items-center gap-2 rounded-md px-1.5 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
								title={d.question}
							>
								<span class="min-w-0 flex-1 truncate text-[0.875rem] text-muted-foreground"
									>{d.taskTitle}</span
								>
								<span class="shrink-0 text-xs font-medium">{d.verdict}</span>
								<span
									class="w-7 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
									title={ago(d.decidedAt, now)}>{shortAge(d.decidedAt, now)}</span
								>
							</a>
						</li>
					{/each}
				</ul>
			{/if}

			{#if tab === 'landed' && todayTotal > 0 && ownCrewShown}
				<a href="/time" class="mt-4 block rounded-md px-1.5 py-1 hover:bg-muted/50">
					<span class="block text-xs text-muted-foreground"
						><span class="font-medium text-foreground">{duration(todayTotal)}</span>
						of crew time today on {todayTasks}
						{todayTasks === 1 ? 'task' : 'tasks'}</span
					>
					<span class="mt-1.5 block"><TimeBar seconds={today} label="Today" /></span>
					<span class="mt-1.5 block text-xs text-muted-foreground"
						>{share('build')}% building · {share('review')}% automated review · {share('captain')}%
						waiting on you</span
					>
				</a>
			{/if}
		{/if}

		<nav class="mt-5 flex flex-col" aria-label="More on deck">
			<a
				href={scope ? `/projects/${encodeURIComponent(scope)}` : '/harbour'}
				class="flex items-center justify-between gap-3 border-t px-1 py-3.5 font-medium hover:text-gold"
				>{scope ? 'Open the project’s page' : 'Open every project in Harbour'}
				<ArrowRight class="size-4 shrink-0 text-gold" aria-hidden="true" /></a
			>
			{#if mates.length}
				<a
					href="/second-mates"
					class="flex items-center justify-between gap-3 border-t px-1 py-3.5 text-muted-foreground hover:text-foreground"
					>Every second mate, with its queue, pull requests and a look at it
					<ArrowRight class="size-4 shrink-0 text-gold" aria-hidden="true" /></a
				>
			{/if}
		</nav>

		{#if fleetGlance.length}
			<section
				class="mt-4 rounded-2xl border bg-card/70 px-4 pt-4 pb-4.5"
				aria-labelledby="rail-glance"
				data-glance
			>
				<h3 id="rail-glance" class="font-semibold">Harbour at a glance</h3>
				<p class="text-sm text-muted-foreground">The fleet, without leaving the bridge.</p>
				<ul>
					{#each fleetGlance as g (g.id)}
						<li class="mt-3 max-md:mt-1">
							<a
								href="/projects/{encodeURIComponent(g.id)}"
								class="group block text-sm max-md:py-1.5"
								aria-label="{g.name}: {g.word}, {g.landed}% of its work landed"
							>
								<span class="flex items-baseline justify-between gap-2" aria-hidden="true">
									<span class="truncate font-medium group-hover:underline">{g.name}</span>
									<span class="shrink-0 text-xs text-muted-foreground">{g.word}</span>
								</span>
								<span class="glance-bar" data-tone={g.tone} aria-hidden="true"
									><span style:width="{Math.max(g.landed, 3)}%"></span></span
								>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	</div>
</aside>
