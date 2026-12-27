<script lang="ts">
	/**
	 * The home page's task rail, where On deck was, narrow so the chat keeps
	 * the width: every task in play as one compact row of two lines. The first
	 * is its state as On deck's live nautical icon (a ship sailing while its
	 * worker is busy, a lighthouse while its checks run, a gold flag when it
	 * waits on the captain, aground when stuck…), its title and its age. Under
	 * it, its passage as a small segmented track, the step it is on (or, when
	 * something is wrong or waits on someone, its flag in words), its project,
	 * and a pull request and live preview when it has them. Rows sit under Needs you
	 * (stuck work, then the captain's calls, then reviews), Under way, then
	 * Landed today and Queued, folded. It is the chat's filter: All
	 * conversation reads everything, and selecting a row focuses the
	 * conversation on that task (`onFocus`); a call about no task in the fleet
	 * brings the call into view in the conversation instead (`onCall`). Its
	 * calls are answered in the chat, not here (lib/taskrail.ts sorts it).
	 * A piece of work (a task and the decisions and follow-ups linked to it,
	 * lib/workgroups.ts) is one row, with how many parts it has; its parts fold
	 * open under it (Build, Decision, Follow-up…), each with where it stands, and
	 * selecting any of them focuses the same conversation, the whole work's.
	 * While Soundings is on, a Health row under All conversation reads its
	 * own thread, with how many of its findings are still open (`onHealth`).
	 * While Fleet's notifications are on, a Fleet row under it reads the Fleet
	 * thread, and under it each member (or event source) with notifications
	 * open reads theirs (`onFleet`); one about a task of the captain's sits
	 * under that task's row instead (lib/notifications.ts).
	 *
	 * New task, under All conversation, starts a conversation with Firstmate
	 * that has no task yet (lib/chat/specs.ts), to talk an idea through for as
	 * long as it takes (`onNewTask`); each one open sits under it, with how far
	 * its draft spec has come and its project, and reads its own thread (`onSpec`).
	 */
	import {
		ArrowLeftRight,
		ChevronRight,
		GitPullRequest,
		HeartPulse,
		MessagesSquare,
		MonitorPlay,
		PanelLeftClose,
		PanelRightClose,
		RadioTower,
		Webhook,
		X
	} from '@lucide/svelte';
	import {
		FLEET,
		isOpen,
		senderOf,
		senderTopic,
		wordsOf,
		type FleetNotification,
		type SenderRow
	} from '$lib/notifications';
	import { ago } from '$lib/format';
	import type { InboxCard } from '$lib/inbox';
	import { DECISION_STATE, shortAge } from '$lib/ondeck';
	import { PART_LABEL } from '$lib/workgroups';
	import { SvelteMap } from 'svelte/reactivity';
	import type { ProjectLabel } from '$lib/projectnames';
	import {
		segments,
		type FlagTone,
		type RailEntry,
		type RailTask,
		type TaskRail
	} from '$lib/taskrail';
	import StateIcon from './StateIcon.svelte';
	import SpecIcon from './SpecIcon.svelte';
	import type { SpecRow } from '$lib/chat/specs';

	let {
		rail,
		labels,
		now,
		focused = null,
		onFocus,
		onCall,
		health = null,
		healthActive = false,
		onHealth,
		fleet = null,
		fleetActive = null,
		onFleet,
		onDismissFleet,
		onClose,
		side = 'left',
		onSwap,
		onHide,
		specs = null,
		specActive = null,
		onSpec,
		onNewTask
	}: {
		rail: TaskRail;
		/** Each project's tag and hue. */
		labels: Map<string, ProjectLabel>;
		now: number;
		/** The task the conversation is focused on, or null for all of it. */
		focused?: string | null;
		onFocus: (taskId: string | null) => void;
		onCall: (card: InboxCard) => void;
		/** The Health thread's open findings while Soundings is on; null hides its row. */
		health?: { open: number } | null;
		/** Whether the Health thread is what is read. */
		healthActive?: boolean;
		onHealth?: () => void;
		/** Fleet's notifications while they are on: the count, each sender's row, and those about the captain's tasks; null hides them. */
		fleet?: {
			open: number;
			asking: number;
			names: string[];
			/** Sends of the captain's own alerts waiting on Ask me first. */
			toSend?: number;
			senders: SenderRow[];
			byTask: Map<string, FleetNotification[]>;
			/** Every notification, for dismissing a sender's open ones from its row. */
			list?: FleetNotification[];
		} | null;
		/** The Fleet thread read (`fleet`, or one sender's), or null. */
		fleetActive?: string | null;
		onFleet?: (topic: string) => void;
		/** A row's ×: these notifications are handled (`what` names them for the Undo). */
		onDismissFleet?: (list: FleetNotification[], what: string) => void;
		/** As a sheet (a narrow screen): put it away. */
		onClose?: () => void;
		/** Docked: which side of the chat it is on, moving it to the other, and hiding it. */
		side?: 'left' | 'right';
		onSwap?: () => void;
		onHide?: () => void;
		/** The open New task conversations, newest first; null hides New task. */
		specs?: SpecRow[] | null;
		/** The conversation read, or null. */
		specActive?: string | null;
		onSpec?: (id: string) => void;
		onNewTask?: () => void;
	} = $props();

	/** The heading's counts: what waits on the captain and stuck work stand out. */
	const counts = $derived(
		[
			rail.counts.waiting
				? { text: `${rail.counts.waiting} wait on you`, tone: 'font-semibold text-gold' }
				: null,
			rail.counts.stuck
				? { text: `${rail.counts.stuck} stuck`, tone: 'font-semibold text-danger' }
				: null,
			{ text: `${rail.counts.under} under way`, tone: '' },
			{ text: `${rail.counts.landed} landed`, tone: '' }
		].filter((c) => c !== null)
	);
	let showLanded = $state(false);
	let showQueued = $state(false);
	/** A piece of work's parts the captain folded open or shut, by its key. */
	const partsOpen = new SvelteMap<string, boolean>();
	/** Its parts show while it is focused or waits on the captain, unless the captain chose otherwise. */
	const showsParts = (e: RailTask) =>
		partsOpen.get(e.key) ??
		(e.work?.parts.some((p) => p.id === focused) ||
			e.flag.tone === 'call' ||
			e.flag.tone === 'danger');

	const FLAG: Record<FlagTone, string> = {
		danger: 'text-danger',
		call: 'text-gold',
		warning: 'text-warning',
		busy: 'text-working',
		muted: 'text-muted-foreground',
		success: 'text-teal',
		quiet: 'text-muted-foreground'
	};
	/** Only what is wrong or waits on someone says its flag in words; the icon says the rest. */
	const spoken = (tone: FlagTone) => tone === 'danger' || tone === 'call' || tone === 'warning';
	// The step now, in the flag's colour; a working one shimmers.
	const NOW: Record<FlagTone, string> = {
		danger: 'bg-danger',
		call: 'bg-gold',
		warning: 'bg-warning',
		busy: 'bg-working seg-live',
		muted: 'bg-muted-foreground/60',
		success: 'bg-teal',
		quiet: 'bg-muted-foreground/40'
	};

	const TONE: Record<string, string> = {
		sea: 'text-sea',
		gold: 'text-gold',
		warning: 'text-warning',
		danger: 'text-danger',
		teal: 'text-teal',
		muted: 'text-muted-foreground'
	};

	const projectOf = (id: string) =>
		!id || id === 'unassigned' ? null : (labels.get(id) ?? { label: id, hue: null, full: id });
	/** Each task's project, to file a held decision with none under the task it came from. */
	const projects = $derived(
		new Map(
			[...rail.needs, ...rail.under, ...rail.landed, ...rail.queued].flatMap((x) =>
				x.kind === 'task' ? [[x.task.id, x.task.projectId] as const] : []
			)
		)
	);
	const projectFor = (e: RailTask) =>
		projectOf(e.task.projectId) ??
		(e.call?.origin ? projectOf(projects.get(e.call.origin) ?? '') : null);
	/** A card's projects: each its parts are in, else its own. */
	const projectsFor = (e: RailTask) => {
		const own = e.work?.projects.map(projectOf).filter((p) => p !== null) ?? [];
		return own.length ? own : [projectFor(e)];
	};

	/** Up and down move between the rows; Home and End jump to the first and last. */
	function moveCard(e: KeyboardEvent) {
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
		const list = e.currentTarget as HTMLElement;
		const cards = [...list.querySelectorAll<HTMLElement>('[data-rail-card]')];
		const i = cards.indexOf(document.activeElement as HTMLElement);
		if (i < 0) return;
		e.preventDefault();
		const n =
			e.key === 'Home'
				? 0
				: e.key === 'End'
					? cards.length - 1
					: Math.max(0, Math.min(cards.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
		cards[n]?.focus();
	}
</script>

{#snippet project(p: { label: string; hue: number | null; full: string } | null)}
	{#if p}<span class="rail-tag" title={p.full}
			><span class="thread-dot" data-hue={p.hue ?? undefined} aria-hidden="true"
			></span>{p.label}</span
		>{/if}
{/snippet}

{#snippet card(e: RailEntry, dim = false)}
	{#if e.kind === 'call'}
		<button
			type="button"
			class="rail-row"
			data-rail-card={e.key}
			data-flag="call"
			title="{e.card.question} (answer it in the conversation)"
			onclick={() => onCall(e.card)}
		>
			<StateIcon state={DECISION_STATE} class="size-[1.15rem] shrink-0" />
			<span class="rail-body">
				<span class="rail-top"
					><span class="rail-title">{e.card.title || e.card.question}</span>{#if e.at}<span
							class="rail-age"
							title={ago(e.at, now)}>{shortAge(e.at, now)}</span
						>{/if}</span
				>
				<span class="rail-line"
					>{@render project(projectOf(e.card.projectId ?? ''))}<span class="min-w-0 truncate"
						>{e.card.taskTitle}</span
					><span class="rail-flag ml-auto text-gold">Your call</span></span
				>
			</span>
		</button>
	{:else if e.work}
		{@const w = e.work}
		{@const open = showsParts(e)}
		<div class="rail-work" data-rail-work={w.key}>
			{@render taskRow(e, dim)}
			<button
				type="button"
				class="rail-chev"
				aria-expanded={open}
				aria-label="{open ? 'Hide' : 'Show'} its {w.parts.length} parts"
				title="{open ? 'Hide' : 'Show'} its {w.parts.length} parts"
				onclick={() => partsOpen.set(e.key, !open)}
				data-rail-parts-toggle
				><ChevronRight
					class="size-3.5 transition-transform {open ? 'rotate-90' : ''}"
					aria-hidden="true"
				/></button
			>
		</div>
		{#if open}
			<div class="rail-parts {dim ? 'opacity-75' : ''}" role="group" aria-label="Its parts">
				{#each w.parts as p (p.id)}
					<button
						type="button"
						class="rail-part"
						aria-current={focused === p.id ? 'true' : undefined}
						data-rail-card="part:{p.id}"
						data-rail-part={p.id}
						data-part-kind={p.kind}
						title="{PART_LABEL[p.kind]}: {p.task.title} ({p.flag.label})"
						onclick={() => onFocus(p.id)}
						><span class="rail-part-kind">{PART_LABEL[p.kind]}</span><span class="rail-part-name"
							>{p.name}</span
						><span
							class="rail-part-state {spoken(p.flag.tone) || p.flag.tone === 'success'
								? `font-semibold ${FLAG[p.flag.tone]}`
								: p.flag.tone === 'busy'
									? 'text-foreground'
									: ''}">{p.flag.label}</span
						></button
					>
				{/each}
			</div>
		{/if}
		{#each w.parts as p (p.id)}{@render fleetRows(p.id)}{/each}
	{:else}
		{@render taskRow(e, dim)}
		{@render fleetRows(e.task.id)}
	{/if}
{/snippet}

{#snippet taskRow(e: RailTask, dim: boolean)}
	{@const t = e.task}
	{@const w = e.work ?? null}
	{@const segs = segments(w?.current ?? t)}
	{@const mine = w ? w.parts.some((p) => p.id === focused) : focused === t.id}
	<button
		type="button"
		class="rail-row {dim ? 'opacity-75' : ''}"
		aria-current={mine ? 'true' : undefined}
		data-rail-card={e.key}
		data-flag={e.flag.tone}
		title={w
			? `${w.title}: ${w.parts.length} parts${e.line ? `. ${e.line}` : ''}`
			: e.line
				? `${t.title}: ${e.line}`
				: t.title}
		onclick={() => onFocus(mine ? null : t.id)}
	>
		<StateIcon state={e.state} class="size-[1.15rem] shrink-0" />
		<span class="rail-body">
			<span class="rail-top"
				><span class="rail-title">{w ? w.title : t.shortTitle}</span>{#if e.at}<span
						class="rail-age"
						title={ago(e.at, now)}>{shortAge(e.at, now)}</span
					>{/if}</span
			>
			<span class="rail-line">
				{#if segs.length}
					<span
						class="flex w-12 shrink-0 gap-[2px]"
						role="img"
						aria-label="Passage: {segs.map((s) => `${s.label} ${s.state}`).join(', ')}"
						data-passage
					>
						{#each segs as s (s.key)}
							<span
								class="h-[3px] min-w-0 flex-1 rounded-full {s.state === 'done'
									? 'bg-teal/70'
									: s.state === 'now'
										? NOW[e.flag.tone]
										: 'bg-border'}"
							></span>
						{/each}
					</span>
				{/if}
				{#if spoken(e.flag.tone)}<span
						class="rail-flag {FLAG[e.flag.tone]}"
						title="{e.flag.label} · {e.step}">{e.flag.label}</span
					>{:else}<span class="shrink-0 font-medium text-foreground/85" title={e.flag.label}
						>{e.step}</span
					>{/if}
				{#each projectsFor(e) as p, i (p?.full ?? i)}{#if i}<span
							class="shrink-0"
							aria-hidden="true">›</span
						>{/if}{@render project(p)}{/each}
				{#if w}<span class="rail-count" data-rail-part-count={w.parts.length}
						>{w.parts.length} parts</span
					>{/if}
				{#if t.pr}<GitPullRequest
						class="size-3.5 shrink-0 text-sea"
						aria-label="Pull request{t.pr.number ? ` #${t.pr.number}` : ''}"
					/>{/if}
				{#if t.preview}<MonitorPlay
						class="size-3.5 shrink-0 text-teal"
						aria-label="Live preview"
					/>{/if}
			</span>
		</span>
	</button>
{/snippet}

{#snippet fleetRows(id: string)}
	{#each fleet?.byTask.get(id) ?? [] as n (`${n.fleet}/${n.id}`)}
		{@const who = senderOf(n)}
		<div class="relative">
			<button
				type="button"
				class="rail-fleet"
				data-rail-fleet={n.id}
				title="{who.name}, {wordsOf(n).chip}: {n.title}"
				onclick={() => onFocus(id)}
			>
				<span class="rail-avatar" aria-hidden="true"
					>{#if who.type === 'source'}<Webhook class="size-3" />{:else}{who.name.slice(
							0,
							1
						)}{/if}</span
				><span class="min-w-0 truncate"
					><span class="font-semibold text-foreground">{who.name}</span>
					<span class={TONE[wordsOf(n).tone]}>{wordsOf(n).chip}</span></span
				>
			</button>
			{#if onDismissFleet}{@render railX(`Dismiss: ${who.name}, ${n.title}`, () =>
					onDismissFleet([n], `${who.name}: ${n.title}`)
				)}{/if}
		</div>
	{/each}
{/snippet}

{#snippet railX(label: string, onclose: () => void)}
	<!-- Crossed off from the rail: always shown, quiet until pointed at. -->
	<button
		type="button"
		class="rail-x"
		aria-label={label}
		title="{label} (Undo brings it back)"
		onclick={(e) => {
			e.stopPropagation();
			onclose();
		}}
		data-rail-dismiss><X class="size-3.5" aria-hidden="true" /></button
	>
{/snippet}

{#snippet heading(label: string, count: number, open: boolean | null, toggle?: () => void)}
	{#if toggle}
		<button
			type="button"
			class="rail-heading cursor-pointer hover:text-foreground"
			aria-expanded={open}
			onclick={toggle}
		>
			<ChevronRight
				class="size-3.5 transition-transform {open ? 'rotate-90' : ''}"
				aria-hidden="true"
			/>{label}<span class="rail-rule" aria-hidden="true"></span><span class="tabular-nums"
				>{count}</span
			>
		</button>
	{:else}
		<h3 class="rail-heading">
			{label}<span class="rail-rule" aria-hidden="true"></span><span class="tabular-nums"
				>{count}</span
			>
		</h3>
	{/if}
{/snippet}

<aside class="flex h-full min-h-0 flex-col" aria-label="Tasks" data-task-rail>
	<header class="flex items-start gap-2 px-4 pt-4 pb-2">
		<div class="min-w-0 flex-1">
			<h2 class="font-title text-[1.6rem] leading-none font-normal">
				On the <em class="text-gold">water</em>
			</h2>
			<p class="mt-1 text-xs leading-relaxed text-muted-foreground" data-rail-counts>
				{#each counts as c, i (c.text)}{#if i}<span class="px-1" aria-hidden="true">·</span
						>{/if}<span class={c.tone}>{c.text}</span>{/each}
			</p>
		</div>
		{#if onSwap}
			<button
				type="button"
				class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
				aria-label={side === 'left' ? 'Move the tasks to the right' : 'Move the tasks to the left'}
				title={side === 'left' ? 'Move the tasks to the right' : 'Move the tasks to the left'}
				onclick={onSwap}
				data-rail-swap><ArrowLeftRight class="size-4" /></button
			>
		{/if}
		{#if onHide}
			<button
				type="button"
				class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
				aria-label="Hide the tasks"
				title="Hide the tasks; the chat's bar brings them back"
				onclick={onHide}
				data-rail-hide
				>{#if side === 'left'}<PanelLeftClose class="size-4" />{:else}<PanelRightClose
						class="size-4"
					/>{/if}</button
			>
		{/if}
		{#if onClose}
			<button
				type="button"
				class="-mr-2 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
				aria-label="Close the tasks"
				onclick={onClose}><X class="size-4" /></button
			>
		{/if}
	</header>

	<div
		class="no-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-6"
		onkeydown={moveCard}
		role="presentation"
	>
		<button
			type="button"
			class="rail-row"
			aria-current={focused === null && !healthActive && !fleetActive && !specActive
				? 'true'
				: undefined}
			data-rail-card="all"
			title="Everything with Firstmate, every task (⌥0)"
			onclick={() => onFocus(null)}
		>
			<MessagesSquare class="size-[1.15rem] shrink-0 text-muted-foreground" aria-hidden="true" />
			<span class="rail-body">
				<span class="rail-top"
					><span class="rail-title">All conversation</span><span class="rail-key" aria-hidden="true"
						>⌥0</span
					></span
				>
			</span>
		</button>

		{#if specs && onNewTask}
			<button
				type="button"
				class="rail-row"
				data-rail-card="new-task"
				title="Talk an idea through with Firstmate before it becomes a task (⌥N)"
				onclick={onNewTask}
			>
				<SpecIcon kind="new" class="size-[1.15rem] shrink-0 text-gold" />
				<span class="rail-body">
					<span class="rail-top"
						><span class="rail-title">New task</span><span class="rail-key" aria-hidden="true"
							>⌥N</span
						></span
					>
				</span>
			</button>
			{#each specs as s (s.id)}
				{@const p = projectOf(s.project ?? '')}
				<button
					type="button"
					class="rail-row rail-sub"
					aria-current={specActive === s.id ? 'true' : undefined}
					data-rail-card="spec:{s.id}"
					data-rail-spec={s.id}
					title="{s.title}: a New task conversation, no task yet"
					onclick={() => onSpec?.(s.id)}
				>
					<SpecIcon kind="spec" class="mt-0.5 size-4 shrink-0 text-gold" />
					<span class="rail-body">
						<span class="rail-top"
							><span class="rail-title rail-spec-title">{s.title}</span><span
								class="rail-age"
								title={ago(s.createdAt, now)}>{shortAge(s.createdAt, now)}</span
							></span
						>
						<span class="rail-line">
							{#if s.state === 'linked'}<span class="rail-flag text-teal">Task created</span>
							{:else if s.state === 'asked'}<span class="rail-flag text-gold"
									>Creating the task…</span
								>
							{:else if s.ready}<span class="rail-flag text-teal" data-spec-ready
									>Ready to create</span
								>
							{:else}
								<span
									class="flex shrink-0 gap-[3px]"
									role="img"
									aria-label="Draft spec: {s.filled} of 5 parts"
									data-spec-meter={s.filled}
								>
									{#each [0, 1, 2, 3, 4] as i (i)}<span
											class="size-[5px] rounded-full {i < s.filled ? 'bg-gold' : 'bg-border'}"
										></span>{/each}
								</span>
								<span class="shrink-0">Draft {s.filled}/5</span>
								{#if s.open}<span class="rail-flag text-gold">{s.open} open</span>{/if}
							{/if}
							{#if p}{@render project(p)}{:else}<span class="rail-tag rail-none">no project</span
								>{/if}
						</span>
					</span>
				</button>
			{/each}
		{/if}

		{#if health && onHealth}
			<button
				type="button"
				class="rail-row"
				aria-current={healthActive ? 'true' : undefined}
				data-rail-card="health"
				title="Soundings’ findings and Firstmate’s replies to them, in a thread of their own"
				onclick={onHealth}
			>
				<HeartPulse
					class="size-[1.15rem] shrink-0 {health.open ? 'text-warning' : 'text-muted-foreground'}"
					aria-hidden="true"
				/>
				<span class="rail-body">
					<span class="rail-top"><span class="rail-title">Health</span></span>
					<span class="rail-line"
						>{#if health.open}<span class="rail-flag text-warning" data-health-open={health.open}
								>{health.open} open {health.open === 1 ? 'finding' : 'findings'}</span
							>{:else}<span class="text-muted-foreground">All handled</span>{/if}</span
					>
				</span>
			</button>
		{/if}

		{#if fleet && onFleet}
			<button
				type="button"
				class="rail-row"
				aria-current={fleetActive === FLEET ? 'true' : undefined}
				data-rail-card="fleet"
				title="Notifications from your fleet: reviews asked of you, questions, blockers, alerts"
				onclick={() => onFleet(FLEET)}
			>
				<RadioTower
					class="size-[1.15rem] shrink-0 {fleet.asking ? 'text-gold' : 'text-muted-foreground'}"
					aria-hidden="true"
				/>
				<span class="rail-body">
					<span class="rail-top"><span class="rail-title">Fleet</span></span>
					<span class="rail-line"
						>{#if fleet.open}<span class="rail-flag text-gold" data-fleet-open={fleet.open}
								>{fleet.open} new{fleet.asking ? ` · ${fleet.asking} for you` : ''}</span
							><span class="min-w-0 truncate">{fleet.names.slice(0, 3).join(', ')}</span
							>{:else if !fleet.toSend}<span class="text-muted-foreground">All handled</span
							>{/if}{#if fleet.toSend}<span class="rail-flag text-brass" data-fleet-to-send
								>{fleet.toSend} to send</span
							>{/if}</span
					>
				</span>
			</button>
			{#each fleet.senders as r (r.sender.key)}
				{@const topic = senderTopic(r.sender.key)}
				<div class="relative">
					<button
						type="button"
						class="rail-row rail-sub"
						aria-current={fleetActive === topic ? 'true' : undefined}
						data-rail-card="fleet:{r.sender.key}"
						title="{r.sender.name}: {r.lead?.title ?? ''}"
						onclick={() => onFleet(topic)}
					>
						{#if r.sender.type === 'source'}
							<span class="rail-avatar" aria-hidden="true"><Webhook class="size-3" /></span>
						{:else}
							<span class="rail-avatar" aria-hidden="true">{r.sender.name.slice(0, 1)}</span>
						{/if}
						<span class="rail-body">
							<span class="rail-top"
								><span class="rail-title">{r.sender.name}</span>{#if r.sender.sub}<span
										class="rail-tag">{r.sender.sub}</span
									>{/if}<span class="rail-age tabular-nums">{r.open}</span></span
							>
							{#if r.lead}<span class="rail-line"
									><span class="rail-flag {TONE[wordsOf(r.lead).tone]}">{wordsOf(r.lead).chip}</span
									><span class="min-w-0 truncate">{r.lead.title}</span></span
								>{/if}
						</span>
					</button>
					{#if onDismissFleet && fleet.list}
						{@const mine = fleet.list.filter(
							(n) => !n.about.yours && isOpen(n, now) && senderOf(n).key === r.sender.key
						)}
						{@render railX(
							`Dismiss ${r.open === 1 ? 'the notification' : `all ${r.open} notifications`} from ${r.sender.name}`,
							() =>
								onDismissFleet(
									mine,
									mine.length === 1
										? `${r.sender.name}: ${mine[0].title}`
										: `${mine.length} from ${r.sender.name}`
								)
						)}
					{/if}
				</div>
			{/each}
		{/if}

		{#if rail.needs.length}
			<section aria-label="Needs you" data-rail-section="needs">
				{@render heading('Needs you', rail.needs.length, null)}
				{#each rail.needs as e (e.key)}{@render card(e)}{/each}
			</section>
		{/if}

		<section aria-label="Under way" data-rail-section="under">
			{@render heading('Under way', rail.under.length, null)}
			{#each rail.under as e (e.key)}{@render card(e)}{:else}
				<p class="px-2 text-sm text-muted-foreground">Nothing under way.</p>
			{/each}
		</section>

		{#if rail.landed.length}
			<section aria-label="Landed today" data-rail-section="landed">
				{@render heading(
					'Landed today',
					rail.landed.length,
					showLanded,
					() => (showLanded = !showLanded)
				)}
				{#if showLanded}{#each rail.landed as e (e.key)}{@render card(e, true)}{/each}{/if}
			</section>
		{/if}

		{#if rail.queued.length}
			<section aria-label="Queued" data-rail-section="queued">
				{@render heading(
					'Queued',
					rail.queued.length,
					showQueued,
					() => (showQueued = !showQueued)
				)}
				{#if showQueued}{#each rail.queued as e (e.key)}{@render card(e, true)}{/each}{/if}
			</section>
		{/if}
	</div>
</aside>

<style>
	.rail-row {
		position: relative;
		display: flex;
		width: 100%;
		cursor: pointer;
		align-items: flex-start;
		gap: 0.6rem;
		border-radius: 0.375rem;
		padding: 0.45rem 0.5rem;
		text-align: left;
		transition: background-color 120ms;
	}
	.rail-row :global(.state) {
		margin-top: 0.05rem;
	}
	.rail-row:hover {
		background: var(--muted);
	}
	.rail-row:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	.rail-row[aria-current='true'] {
		background: color-mix(in oklab, var(--gold), transparent 88%);
	}
	.rail-row[aria-current='true']::before {
		content: '';
		position: absolute;
		inset: 0.35rem auto 0.35rem -0.2rem;
		width: 3px;
		border-radius: 9999px;
		background: var(--gold);
	}
	.rail-body {
		display: flex;
		min-width: 0;
		flex: 1;
		flex-direction: column;
		gap: 0.2rem;
	}
	.rail-top {
		display: flex;
		min-width: 0;
		align-items: baseline;
		gap: 0.5rem;
	}
	.rail-title {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.92rem;
		font-weight: 600;
		line-height: 1.25;
	}
	.rail-flag {
		flex-shrink: 0;
		font-size: 0.72rem;
		font-weight: 600;
	}
	.rail-line {
		display: flex;
		min-width: 0;
		overflow: hidden;
		align-items: center;
		gap: 0.45rem;
		font-size: 0.75rem;
		color: var(--muted-foreground);
	}
	.rail-age {
		margin-left: auto;
		flex-shrink: 0;
		font-size: 0.75rem;
		color: var(--muted-foreground);
		font-variant-numeric: tabular-nums;
	}
	.rail-tag {
		display: inline-flex;
		min-width: 2.75rem;
		flex-shrink: 1;
		text-overflow: ellipsis;
		align-items: center;
		gap: 0.3rem;
		overflow: hidden;
		font-family: var(--font-mono);
		font-size: 0.68rem;
		white-space: nowrap;
		color: var(--muted-foreground);
	}
	.rail-key {
		flex-shrink: 0;
		border: 1px solid var(--border);
		border-radius: 0.25rem;
		padding: 0 0.3rem;
		font-family: var(--font-mono);
		font-size: 0.65rem;
		font-weight: 400;
		color: var(--muted-foreground);
	}
	.rail-heading {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 0.5rem;
		padding: 0.9rem 0.5rem 0.35rem;
		font-size: 0.68rem;
		font-weight: 600;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		color: var(--muted-foreground);
	}
	.rail-sub {
		padding-left: 1.6rem;
	}
	.rail-avatar {
		display: flex;
		width: 1.15rem;
		height: 1.15rem;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		border-radius: 9999px;
		background: color-mix(in oklab, var(--sea), transparent 85%);
		font-size: 0.65rem;
		font-weight: 600;
		color: var(--sea);
	}
	.rail-fleet {
		display: flex;
		width: calc(100% - 1.6rem);
		margin: -0.1rem 0 0.25rem 1.6rem;
		cursor: pointer;
		align-items: center;
		gap: 0.4rem;
		border-left: 2px solid var(--gold);
		border-radius: 0 0.3rem 0.3rem 0;
		background: color-mix(in oklab, var(--gold), transparent 92%);
		padding: 0.25rem 0.5rem;
		font-size: 0.72rem;
		text-align: left;
		color: var(--muted-foreground);
	}
	.rail-x {
		position: absolute;
		top: 50%;
		right: 0.15rem;
		display: grid;
		width: 1.5rem;
		height: 1.5rem;
		transform: translateY(-50%);
		cursor: pointer;
		place-items: center;
		border-radius: 0.3rem;
		color: color-mix(in oklab, var(--muted-foreground), transparent 30%);
	}
	.rail-x:hover,
	.rail-x:focus-visible {
		background: var(--muted);
		color: var(--foreground);
	}
	@media (pointer: coarse) {
		.rail-x {
			width: 2.5rem;
			height: 2.5rem;
		}
	}
	/* Room for the × at the row's end. */
	.relative > :global(.rail-sub),
	.relative > .rail-fleet {
		padding-right: 1.9rem;
	}
	@media (pointer: coarse) {
		.relative > :global(.rail-sub),
		.relative > .rail-fleet {
			padding-right: 2.9rem;
		}
	}
	.rail-fleet:hover {
		background: color-mix(in oklab, var(--gold), transparent 85%);
	}
	@media (max-width: 767px) {
		.rail-fleet {
			min-height: 2.75rem;
		}
	}
	.rail-spec-title {
		font-family: var(--font-title);
		font-size: 1.02rem;
		font-style: italic;
		font-weight: 400;
	}
	.rail-none {
		border: 1px dashed var(--border);
		border-radius: 0.25rem;
		padding: 0 0.3rem;
	}
	.rail-rule {
		height: 1px;
		flex: 1;
		background: var(--hair);
	}
	/* A piece of work's row beside its chevron: the row gives way, so the chevron stays in sight. */
	.rail-work {
		display: flex;
		min-width: 0;
		align-items: flex-start;
	}
	.rail-work > .rail-row {
		min-width: 0;
		flex: 1;
	}
	.rail-count {
		flex-shrink: 0;
		border: 1px solid var(--border);
		border-radius: 0.25rem;
		padding: 0 0.3rem;
		font-size: 0.68rem;
		color: var(--muted-foreground);
	}
	.rail-chev {
		display: grid;
		width: 1.5rem;
		height: 1.5rem;
		flex-shrink: 0;
		margin-top: 0.35rem;
		cursor: pointer;
		place-items: center;
		border-radius: 0.3rem;
		color: var(--muted-foreground);
	}
	.rail-chev:hover,
	.rail-chev:focus-visible {
		background: var(--muted);
		color: var(--foreground);
	}
	@media (pointer: coarse) {
		.rail-chev {
			width: 2.5rem;
			height: 2.5rem;
			margin-top: 0;
		}
	}
	/* A piece of work's parts, hung from its icon. */
	.rail-parts {
		margin: -0.15rem 0 0.3rem 1.05rem;
		border-left: 1px solid var(--hair);
	}
	.rail-part {
		display: flex;
		width: 100%;
		cursor: pointer;
		align-items: baseline;
		gap: 0.45rem;
		border-radius: 0 0.3rem 0.3rem 0;
		padding: 0.2rem 0.5rem 0.2rem 0.75rem;
		font-size: 0.78rem;
		text-align: left;
	}
	.rail-part:hover {
		background: var(--muted);
	}
	.rail-part:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	.rail-part[aria-current='true'] {
		background: color-mix(in oklab, var(--gold), transparent 90%);
	}
	@media (pointer: coarse) {
		.rail-part {
			min-height: 2.5rem;
			align-items: center;
		}
	}
	.rail-part-kind {
		width: 4.6rem;
		flex-shrink: 0;
		font-size: 0.6rem;
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		white-space: nowrap;
		color: var(--muted-foreground);
	}
	.rail-part-name {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.rail-part-state {
		flex-shrink: 0;
		font-size: 0.7rem;
		color: var(--muted-foreground);
	}
</style>
