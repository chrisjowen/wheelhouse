<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { fly } from 'svelte/transition';
	import { X } from '@lucide/svelte';
	import { page } from '$app/state';
	import { currentFleet, currentMessages, live } from '$lib/client/live.svelte';
	import { HEALTH, healthItems, openFindings } from '$lib/chat/health';
	import { healthTidy } from '$lib/client/healththread';
	import { byTask, fleetSummary, isFleetTopic, markYours, senderRows } from '$lib/notifications';
	import { firstmateChat } from '$lib/client/chat.svelte';
	import { slots } from '$lib/client/slots.svelte';
	import { slotKey } from '$lib/plugins/keys';
	import { chatDecision, chatDraft, chatMention } from '$lib/chat/mention';
	import Chat from '$lib/components/firstmate/Chat.svelte';
	import TaskRail from '$lib/components/firstmate/TaskRail.svelte';
	import TaskStrip from '$lib/components/firstmate/TaskStrip.svelte';
	import TaskLogbook from '$lib/components/firstmate/TaskLogbook.svelte';
	import TaskFocus, { FIRSTMATE_TAB } from '$lib/components/firstmate/TaskFocus.svelte';
	import TaskView, { type TaskRead, type TaskSeed } from '$lib/components/wh/TaskView.svelte';
	import TellFleet from '$lib/components/firstmate/TellFleet.svelte';
	import ResizableRail from '$lib/components/wh/ResizableRail.svelte';
	import { homeLayout } from '$lib/client/layout.svelte';
	import { composerBus } from '$lib/components/firstmate/bus.svelte';
	import { openedDecisions } from '$lib/client/opened.svelte';
	import { calls } from '$lib/client/calls.svelte';
	import { inbox } from '$lib/client/inbox.svelte';
	import { aliases } from '$lib/client/aliases.svelte';
	import { escalated, type InboxCard, type InboxView } from '$lib/inbox';
	import { deckOf } from '$lib/ondeck';
	import { projectLabels } from '$lib/projectnames';
	import {
		callTask,
		lineOf,
		railOrder,
		stateOf,
		taskFlag,
		taskRail,
		type RailTask
	} from '$lib/taskrail';
	import { focusTabs, taskTabs as pageTabs, type TaskTab } from '$lib/taskpage';
	import type { TaskDetail, TimelineEntry } from '$lib/types';
	import { PASSAGE_TAB } from '$lib/tasklogbook';
	import { taskEvents } from '$lib/chat/taskevents';
	import { afterNavigate, goto, replaceState } from '$app/navigation';

	/**
	 * The home page, the Bridge: one pane for talking to Firstmate and keeping
	 * an eye on every task. The task rail (resizable, docked where On deck was;
	 * a sheet on narrow screens) lists every task in play with its passage and
	 * a flag for what is wrong or waits on the captain, and it is the chat's
	 * filter: selecting a task (`?task=<id>`) focuses the conversation on it,
	 * with the task page's switches over it (`&tab=`, the Firstmate chat when
	 * absent), and All conversation reads everything. Calls are answered in the
	 * chat where they were asked. The header's project switcher can still read
	 * the chat one project or topic at a time (`?project=`, `?thread=`); the
	 * rail's Health row reads Soundings' thread (`?thread=health`).
	 *
	 * On a wide screen a focused task splits the page: the chat stays on the
	 * left, its logbook column (the passage, with what happened at each step)
	 * on the right, and a switch opens as a sheet sliding over the chat. The
	 * rail meanwhile folds to a strip of icons, slides out only on asking, or
	 * stays in full (Settings → Layout). Narrower, the switches sit under the
	 * task as tabs in place of the chat, the logbook among them as Passage.
	 */
	let { data } = $props();

	const fleet = $derived(currentFleet());
	const tasks = $derived(fleet?.tasks ?? []);
	const scope = $derived(page.url.searchParams.get('project'));
	const thread = $derived(page.url.searchParams.get('thread') ?? scope);

	// ---- focus: the task read, and its switch ----
	const focus = $derived(page.url.searchParams.get('task'));
	const tab = $derived(page.url.searchParams.get('tab') || FIRSTMATE_TAB);
	/** Focuses the conversation on a task (null: all of it), on its Firstmate chat unless a switch is named. */
	function focusOn(id: string | null, switchTo: string | null = null) {
		const url = new URL(page.url);
		url.searchParams.delete('project');
		url.searchParams.delete('thread');
		url.searchParams.delete('tab');
		if (id) url.searchParams.set('task', id);
		else url.searchParams.delete('task');
		if (id && switchTo && switchTo !== FIRSTMATE_TAB) url.searchParams.set('tab', switchTo);
		void goto(`${url.pathname}${url.search}`, { noScroll: true, keepFocus: true });
		if (!wide) railOpen = false;
		railSlid = false;
	}
	function pickTab(next: string) {
		if (!focus || next === tab) return;
		const url = new URL(page.url);
		if (next === FIRSTMATE_TAB) url.searchParams.delete('tab');
		else url.searchParams.set('tab', next);
		void goto(`${url.pathname}${url.search}`, {
			noScroll: true,
			keepFocus: true,
			replaceState: true
		});
	}
	function pickThread(topic: string | null) {
		const project = topic && fleet?.projects.some((p) => p.id === topic);
		const q = !topic
			? ''
			: project
				? `?project=${encodeURIComponent(topic)}`
				: `?thread=${encodeURIComponent(topic)}`;
		void goto(`/${q}`, { noScroll: true, keepFocus: true });
	}

	// ---- the rail: every task in play, its call folded into its card ----
	const seedInbox = $derived(page.data.inbox as InboxView | undefined);
	const inboxView = $derived(inbox.view(seedInbox));
	const decisions = $derived(
		inboxView?.available
			? {
					shown: inbox.shown(live.now, seedInbox).shown.filter(escalated),
					all: inboxView.cards
				}
			: null
	);
	const rail = $derived(taskRail(deckOf(tasks, live.now, decisions), tasks));
	const waiting = $derived(rail.counts.waiting + rail.counts.stuck);
	// The Health thread (lib/chat/health.ts): on the rail while Soundings is on, with its open findings.
	const health = $derived(
		live.soundings.on
			? {
					open: openFindings(
						healthItems(live.soundings, currentMessages()?.messages ?? []),
						healthTidy()
					).length
				}
			: null
	);
	// Fleet's notifications (lib/notifications.ts): a Fleet row, each sender's, and those about a task under it.
	const fleetRail = $derived.by(() => {
		const v = live.notifications;
		if (!v?.on) return null;
		const list = markYours(v.notifications, tasks);
		return {
			...fleetSummary(list, live.now),
			toSend: v.asks.length,
			senders: senderRows(list, live.now),
			byTask: byTask(list, live.now)
		};
	});
	$effect(() => aliases.load());
	const labels = $derived(projectLabels(fleet?.projects ?? [], aliases.names));

	// The focused task: its card on the rail (its flag and call), else as the fleet has it.
	const focusTask = $derived(focus ? (tasks.find((t) => t.id === focus) ?? null) : null);
	const focusCard = $derived(
		focus
			? ([...rail.needs, ...rail.under, ...rail.landed, ...rail.queued].find(
					(e): e is RailTask => e.kind === 'task' && e.task.id === focus
				) ?? null)
			: null
	);
	// A held decision with no project of its own shows under the project of the task it came from.
	const focusProject = $derived.by(() => {
		const own = (id: string | null | undefined) => {
			const p = id ? tasks.find((t) => t.id === id)?.projectId : null;
			return p && p !== 'unassigned' ? p : null;
		};
		if (!focus) return null;
		const hold = inboxView?.cards.find((c) => c.kind === 'hold' && c.taskId === focus);
		return (
			own(focus) ??
			(hold?.projectId && hold.projectId !== 'unassigned' ? hold.projectId : null) ??
			own(hold?.origin)
		);
	});
	const focusLabel = $derived(focusProject ? (labels.get(focusProject) ?? null) : null);

	// Only once mounted: replaceState before the router starts throws and stops the page loading,
	// and a task's evidence is read in the browser.
	let mounted = $state(false);
	// The task's own switches, as its page has them. Its evidence is read in the browser once the
	// page is up, so focusing on a task never waits on the server: the switches show at once from
	// what the fleet knows, counted once the evidence is in.
	function readTask(id: string): Promise<TaskRead> {
		return fetch(`/api/tasks/${encodeURIComponent(id)}`)
			.then(async (r) =>
				r.ok
					? { detail: (await r.json()) as TaskDetail, problem: null }
					: { detail: null, problem: `The task’s details cannot be read (${r.status}).` }
			)
			.catch((e: unknown) => ({
				detail: null,
				problem: `The task’s details cannot be read: ${(e as Error)?.message ?? e}`
			}));
	}
	// The task's evidence as its view last read it, for the logbook beside the chat.
	let focusDetail = $state<{ id: string; detail: TaskDetail | null }>({ id: '', detail: null });
	const seed = $derived<TaskSeed | null>(
		mounted && focus ? { id: focus, detail: untrack(() => readTask(focus)), slotsAt: 0 } : null
	);
	let taskTabs = $state<{ id: string; tabs: TaskTab[] }>({ id: '', tabs: [] });
	// Its history, once read, for its events in the chat.
	let history = $state<{ id: string; timeline: TimelineEntry[] | null }>({
		id: '',
		timeline: null
	});
	$effect(() => {
		const s = seed;
		if (!s) return;
		void Promise.resolve(s.detail).then((r) => {
			const t = r.detail?.timeline;
			history = { id: s.id, timeline: t?.available ? t.value : null };
		});
	});
	const focusEvents = $derived(
		focusTask ? taskEvents(focusTask, history.id === focusTask.id ? history.timeline : null) : []
	);
	// A switch with something the captain has not opened since it came: a preview, a pull request.
	let opened = $state<Record<string, number>>({});
	$effect(() => {
		if (!focus || tab === FIRSTMATE_TAB) return;
		const key = `${focus}/${tab}`;
		untrack(() => (opened = { ...opened, [key]: Date.now() }));
	});
	const fresh = $derived.by(() => {
		if (!focusTask) return [];
		const since = (t: string) => opened[`${focusTask.id}/${t}`] ?? 0;
		const out: string[] = [];
		const previewAt = focusTask.preview ? Date.parse(focusTask.preview.reportedAt) || 1 : 0;
		if (previewAt && previewAt > since('preview')) out.push('preview');
		if (focusTask.pr && !since('changes')) out.push('changes');
		return out;
	});
	const switches = $derived(
		taskTabs.id === focus
			? taskTabs.tabs
			: focusTask
				? focusTabs(
						pageTabs({
							preview: !!focusTask.preview,
							shots: focusTask.screenshots,
							files: focusTask.filesChanged ?? 0,
							docs: 0,
							plugins: []
						})
					)
				: []
	);
	let coverScroller = $state<HTMLElement | null>(null);
	// Narrow, the logbook is a switch of its own, after the chat's.
	const narrowSwitches = $derived(
		focusTask ? [{ id: PASSAGE_TAB, label: 'Passage' }, ...switches] : switches
	);

	const plugins = $derived(slots.entries(slotKey.fleet, data.slots, data.slotsAt));
	$effect(() => {
		void live.revision;
		slots.refresh(slotKey.fleet, data.slotsAt);
	});

	/** A call brought into view in the conversation: focused on its task, or all of it when the fleet has none. */
	function showCall(card: Pick<InboxCard, 'id'> & Partial<InboxCard>) {
		const full = card.taskId ? card : inboxView?.cards.find((c) => c.id === card.id);
		const about = full?.taskId ? callTask(full as InboxCard) : null;
		const task = about && tasks.some((t) => t.id === about) ? about : null;
		if (task !== focus || tab !== FIRSTMATE_TAB) focusOn(task);
		openedDecisions.add(card.id);
		composerBus.decision = card.id;
		if (!wide) railOpen = false;
	}
	// The header's unseen count: that call, in the conversation.
	$effect(() => {
		const id = calls.jump;
		if (!id) return;
		calls.jump = null;
		untrack(() => showCall({ id }));
	});

	// `/?chat=<task id>` (a task's "Ask Firstmate about this") starts a message mentioning it, once;
	// `&draft=<text>` (or `/?draft=` alone) adds words after it, e.g. "I'd decide differently".
	// `/?decision=<card id>` (a decision's Chat about this) brings that decision into the chat.
	const mention = chatMention();
	const takeDraft = chatDraft();
	let decisionAsked = $state<string | null>(null);
	afterNavigate((nav) => (decisionAsked = chatDecision(nav)));
	$effect(() => {
		if (!mounted) return;
		const ref = mention(page.url, fleet);
		const draft = takeDraft(page.url, fleet);
		const decision = decisionAsked;
		decisionAsked = null;
		if (!ref && !draft && !decision) return;
		if (ref) composerBus.pending = ref;
		if (ref && !wide) railOpen = false;
		if (draft) composerBus.draft = draft;
		const url = new URL(page.url);
		url.searchParams.delete('chat');
		url.searchParams.delete('draft');
		url.searchParams.delete('decision');
		replaceState(url, {});
		if (decision) untrack(() => showCall({ id: decision }));
	});

	/** Tell the fleet, from the focused task. */
	let tellFleet = $state(false);

	// Narrow: the chat alone, the rail as a sheet. Wide: a docked rail, resizable, its width remembered.
	let wide = $state(true);
	let railOpen = $state(true);
	// Wide and focused: the chat, its logbook beside it and a switch as a sheet over the chat.
	const split = $derived(wide && !!focus);
	const sheet = $derived(split && tab !== FIRSTMATE_TAB && tab !== PASSAGE_TAB);
	// The rail while a task is focused (Settings → Layout): in full, a strip, or slid out on asking.
	const railMode = $derived(split ? homeLayout.focusRail : 'full');
	const railDocked = $derived(wide && railOpen && railMode === 'full');
	const railStrip = $derived(wide && railOpen && railMode === 'strip');
	let railSlid = $state(false);
	// Too little room for the chat beside the logbook (a full rail on a laptop): the logbook
	// folds to its spine on its own, until the captain unfolds it anyway.
	let focusWidth = $state(0);
	let unfoldedAnyway = $state(false);
	const cramped = $derived(focusWidth > 0 && focusWidth < 840);
	const logbookFolded = $derived(homeLayout.logbookFolded || (cramped && !unfoldedAnyway));
	function foldLogbook(folded: boolean) {
		unfoldedAnyway = !folded && cramped;
		homeLayout.foldLogbook(folded);
	}
	// The sheet slides out under the task's line, so its title and status stay in view.
	let chatBox = $state<HTMLElement | null>(null);
	let sheetTop = $state(0);
	$effect(() => {
		const box = chatBox;
		void focus;
		if (!box || !split) return;
		const measure = () => {
			const head = box.querySelector('[data-task-focus]');
			sheetTop = head ? head.getBoundingClientRect().bottom - box.getBoundingClientRect().top : 0;
		};
		measure();
		const resized = new ResizeObserver(measure);
		resized.observe(box);
		const head = box.querySelector('[data-task-focus]');
		if (head) resized.observe(head);
		// The chat's search opening above the task's line moves it down.
		const moved = new MutationObserver(measure);
		const chat = box.querySelector('section');
		if (chat) moved.observe(chat, { childList: true });
		return () => {
			resized.disconnect();
			moved.disconnect();
		};
	});
	$effect(() => {
		if (!split) railSlid = false;
	});
	function toggleRail() {
		if (wide && railOpen && railMode !== 'full') railSlid = !railSlid;
		else railOpen = !railOpen;
	}

	// ⌥0 (or Esc) reads everything again; ⌥1–9 focus the rail's first nine cards.
	function keydown(e: KeyboardEvent) {
		const target = e.target as Element | null;
		if (target?.closest?.('[data-firstmate-terminal]')) return;
		if (e.key === 'Escape' && focus && !e.defaultPrevented) {
			const typing = target?.closest?.(
				'input, textarea, select, [contenteditable="true"], [role="dialog"]'
			);
			if (typing) return;
			e.preventDefault();
			// A slid-out rail, then an open sheet, put away first.
			if (railSlid) railSlid = false;
			else if (sheet) pickTab(FIRSTMATE_TAB);
			else focusOn(null);
			return;
		}
		if (!e.altKey || e.metaKey || e.ctrlKey) return;
		const digit = /^Digit([0-9])$/.exec(e.code);
		if (!digit) return;
		const n = Number(digit[1]);
		if (n === 0) {
			e.preventDefault();
			focusOn(null);
			return;
		}
		const entry = railOrder(rail)[n - 1];
		if (!entry) return;
		e.preventDefault();
		if (entry.kind === 'task') focusOn(entry.task.id);
		else showCall(entry.card);
	}

	onMount(() => {
		mounted = true;
		homeLayout.load();
		const mq = window.matchMedia('(min-width: 1024px)');
		const sync = () => {
			wide = mq.matches;
			railOpen = mq.matches;
		};
		sync();
		mq.addEventListener('change', sync);
		const disconnect = firstmateChat.connect();
		return () => {
			mq.removeEventListener('change', sync);
			disconnect();
		};
	});
</script>

<svelte:head
	><title>{focusTask ? `${focusTask.shortTitle} · ` : ''}Firstmate · Wheelhouse</title></svelte:head
>
<svelte:window onkeydown={keydown} />

{#snippet taskRailView(onClose?: () => void)}
	<TaskRail
		{rail}
		{labels}
		now={live.now}
		focused={focus}
		onFocus={(id) => focusOn(id)}
		onCall={showCall}
		{health}
		healthActive={!focus && thread === HEALTH}
		fleet={fleetRail}
		fleetActive={!focus && isFleetTopic(thread) ? thread : null}
		onFleet={(topic) => {
			pickThread(thread === topic && !focus ? null : topic);
			if (!wide) railOpen = false;
		}}
		onHealth={() => {
			pickThread(thread === HEALTH && !focus ? null : HEALTH);
			if (!wide) railOpen = false;
		}}
		{onClose}
		side={homeLayout.side}
		onSwap={onClose ? undefined : () => homeLayout.swap()}
		onHide={onClose ? undefined : () => (railOpen = false)}
	/>
{/snippet}

{#snippet focusHeader()}
	{#if focus}
		<TaskFocus
			id={focus}
			task={focusTask}
			project={focusLabel}
			flag={focusCard?.flag ?? (focusTask ? taskFlag(focusTask) : null)}
			sign={focusCard?.state ?? (focusTask ? stateOf(focusTask, null) : null)}
			line={focusCard?.line ?? (focusTask ? lineOf(focusTask, null) : null)}
			tabs={narrowSwitches}
			active={tab}
			callWaiting={!!focusCard?.call}
			{fresh}
			{split}
			onTab={pickTab}
			onBack={() => focusOn(null)}
			onTellFleet={live.notifications?.on ? () => (tellFleet = true) : undefined}
		/>
	{/if}
{/snippet}

{#snippet taskView()}
	{#if focus && seed}
		{#key focus}
			<TaskView
				id={focus}
				{seed}
				embedded
				bare
				tab={tab === FIRSTMATE_TAB || tab === PASSAGE_TAB ? null : tab}
				scroller={coverScroller}
				ontabs={(tabs) => (taskTabs = { id: focus, tabs })}
				ontab={pickTab}
				ondetail={(detail) => (focusDetail = { id: focus, detail })}
			/>
		{/key}
	{/if}
{/snippet}

{#snippet logbook(folded: boolean, tabbed = false)}
	{#if focusTask}
		<TaskLogbook
			task={focusTask}
			detail={focusDetail.id === focusTask.id ? focusDetail.detail : null}
			tabs={switches}
			active={sheet ? tab : null}
			{fresh}
			{folded}
			{tabbed}
			onTab={(t) => pickTab(t === tab ? FIRSTMATE_TAB : t)}
			onFold={foldLogbook}
		/>
	{/if}
{/snippet}

{#snippet cover()}
	{#if focus && seed}
		<div
			bind:this={coverScroller}
			class="no-scrollbar h-full overflow-y-auto"
			data-focus-switch={tab}
		>
			{#if tab === PASSAGE_TAB}{@render logbook(false, true)}{/if}
			<div hidden={tab === PASSAGE_TAB}>{@render taskView()}</div>
		</div>
	{/if}
{/snippet}

<!-- The task rail docks left (the default) or right of the chat, as the captain set it. -->
<main class="flex min-h-0 flex-1 {homeLayout.side === 'left' ? 'flex-row-reverse' : ''}">
	<div class="flex min-h-0 min-w-0 flex-1" bind:clientWidth={focusWidth}>
		<div class="relative flex min-h-0 min-w-0 flex-1 overflow-hidden" bind:this={chatBox}>
			<Chat
				token={data.sessionToken}
				railOpen={railDocked || railStrip}
				{waiting}
				now={live.now}
				pluginEntries={plugins}
				{tasks}
				projects={fleet?.projects ?? []}
				railSide={homeLayout.side}
				{thread}
				onPickThread={pickThread}
				focusTask={focus}
				onFocusTask={(id) => focusOn(id)}
				focusTitle={focusTask?.shortTitle ?? focus}
				{focusHeader}
				cover={split ? undefined : cover}
				covered={!split && !!focus && tab !== FIRSTMATE_TAB}
				taskEvents={focusEvents}
				onTaskTab={pickTab}
				onToggleRail={toggleRail}
			/>
			{#if split && seed}
				<!-- A switch as a sheet over the chat, slid out from the logbook; kept drawn for coming back. -->
				<section
					class="absolute right-0 bottom-0 z-30 flex w-[min(calc(100%-3rem),60rem)] flex-col border-l bg-card shadow-2xl transition-[translate,visibility] duration-300 ease-out motion-reduce:transition-none {sheet
						? 'visible translate-x-0'
						: 'invisible translate-x-full'}"
					aria-label="The task's {switches.find((s) => s.id === tab)?.label ?? 'view'}"
					style="top: {sheetTop}px"
					inert={!sheet}
					data-focus-sheet={sheet ? tab : undefined}
				>
					<div class="flex h-11 shrink-0 items-center border-b bg-card pr-2">
						<div
							class="no-scrollbar flex h-11 min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-3"
							role="tablist"
							aria-label="Task"
						>
							{#each switches as s (s.id)}
								<button
									type="button"
									role="tab"
									id="tab-{s.id}"
									aria-selected={tab === s.id}
									aria-controls="panel-{s.id}"
									tabindex={tab === s.id ? 0 : -1}
									class="-mb-px inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 border-b-2 px-2.5 text-[0.95rem] font-semibold tracking-[0.1em] whitespace-nowrap transition-colors outline-none [font-variant-caps:all-small-caps] focus-visible:bg-muted/70 {tab ===
									s.id
										? 'border-brass text-foreground'
										: 'border-transparent text-muted-foreground hover:text-foreground'}"
									onclick={() => pickTab(s.id)}
									data-switch={s.id}
									>{s.label}{#if s.count}<span
											class="rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums"
											>{s.count}</span
										>{/if}</button
								>
							{/each}
						</div>
						<button
							type="button"
							class="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
							aria-label="Close, back to the chat"
							title="Close, back to the chat (Esc)"
							onclick={() => pickTab(FIRSTMATE_TAB)}
							data-sheet-close><X class="size-4" /></button
						>
					</div>
					<div
						bind:this={coverScroller}
						class="no-scrollbar min-h-0 flex-1 overflow-y-auto"
						data-focus-switch={tab}
					>
						{@render taskView()}
					</div>
				</section>
			{/if}
		</div>
		{#if split && focusTask}
			{#if logbookFolded}
				{@render logbook(true)}
			{:else}
				<ResizableRail
					storageKey="wheelhouse-logbook-w"
					label="Resize the passage and timeline"
					defaultWidth={360}
					side="right"
					class="bg-panel"
				>
					{@render logbook(false)}
				</ResizableRail>
			{/if}
		{/if}
	</div>
	{#if railDocked}
		<ResizableRail
			storageKey="wheelhouse-task-rail-w"
			label="Resize the tasks"
			defaultWidth={300}
			side={homeLayout.side}
			class="bg-panel"
		>
			{@render taskRailView()}
		</ResizableRail>
	{:else if railStrip}
		<div
			class="w-16 shrink-0 bg-panel {homeLayout.side === 'left' ? 'border-r' : 'border-l'}"
			data-rail-strip
		>
			<TaskStrip
				{rail}
				focused={focus}
				onFocus={(id) => focusOn(id)}
				onCall={showCall}
				onExpand={() => (railSlid = true)}
				side={homeLayout.side}
			/>
		</div>
	{/if}
</main>

<TellFleet bind:open={tellFleet} task={focusTask} token={data.sessionToken} />

{#if (railOpen && !wide) || railSlid}
	<button
		class="fixed inset-0 z-40 bg-black/40"
		aria-label="Close the tasks"
		onclick={() => (wide ? (railSlid = false) : (railOpen = false))}
	></button>
	<div
		class="fixed inset-y-0 z-50 w-[min(24rem,90vw)] bg-panel shadow-xl {wide &&
		homeLayout.side === 'right'
			? 'right-0 border-l'
			: 'left-0 border-r'}"
		transition:fly={{
			x: wide && homeLayout.side === 'right' ? 320 : -320,
			opacity: 1,
			duration: 220
		}}
		data-rail-slid={wide ? '' : undefined}
	>
		{@render taskRailView(() => (wide ? (railSlid = false) : (railOpen = false)))}
	</div>
{/if}
