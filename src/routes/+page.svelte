<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { fly } from 'svelte/transition';
	import { page } from '$app/state';
	import { currentFleet, currentHealth, currentMessages, live } from '$lib/client/live.svelte';
	import { HEALTH, healthItems, openFindings } from '$lib/chat/health';
	import { healthTidy } from '$lib/client/healththread';
	import {
		byTask,
		fleetSummary,
		isFleetTopic,
		markYours,
		senderRows,
		type FleetNotification
	} from '$lib/notifications';
	import { clearNotifications, setNotifyState } from '$lib/client/notifications.svelte';
	import { undo } from '$lib/client/dismiss.svelte';
	import { firstmateChat } from '$lib/client/chat.svelte';
	import { slots } from '$lib/client/slots.svelte';
	import { slotKey } from '$lib/plugins/keys';
	import { chatDecision, chatDraft, chatMention } from '$lib/chat/mention';
	import Chat from '$lib/components/firstmate/Chat.svelte';
	import TaskRail from '$lib/components/firstmate/TaskRail.svelte';
	import TaskLogbook from '$lib/components/firstmate/TaskLogbook.svelte';
	import TaskPanelTabs from '$lib/components/firstmate/TaskPanelTabs.svelte';
	import TaskFocus, { FIRSTMATE_TAB } from '$lib/components/firstmate/TaskFocus.svelte';
	import TaskView, { type TaskRead, type TaskSeed } from '$lib/components/wh/TaskView.svelte';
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
	import { panelTabs, PASSAGE_TAB } from '$lib/tasklogbook';
	import { taskEvents } from '$lib/chat/taskevents';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import {
		carriedDraft,
		createMessage,
		DRAFT_MAX,
		heardThisSession,
		isSpecTopic,
		parseDraft,
		readiness,
		specFiles,
		specNews,
		specTitle,
		type SpecRow
	} from '$lib/chat/specs';
	import { withThread } from '$lib/chat/topics';
	import { specs } from '$lib/client/specs.svelte';
	import SpecHeader from '$lib/components/firstmate/SpecHeader.svelte';
	import SpecDraftSheet from '$lib/components/firstmate/SpecDraftSheet.svelte';
	import SpecCreate from '$lib/components/firstmate/SpecCreate.svelte';
	import { Undo2, X } from '@lucide/svelte';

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
	 * left, never covered, and beside it a panel with tabs across its top: the
	 * Overview (what the task is doing, what waits, its pull request and preview
	 * at a glance, and its passage, with what happened at each step) first, then
	 * the Timeline and the task's views; the panel resizes, widens and folds to a
	 * spine. The rail meanwhile stays in full beside the chat. Narrower, the switches sit under the
	 * task as tabs in place of the chat, the logbook among them as Passage.
	 *
	 * New task on the rail (⌥N) starts a New task conversation (lib/chat/specs.ts), read as its
	 * own thread (`?thread=spec-…`) with its header over the chat and its draft spec beside it
	 * (over it on a narrow screen). Create task sends Firstmate one message there; when Firstmate
	 * links the task it made, the conversation is removed (with Undo) or kept, as the captain chose,
	 * and the page moves to the task.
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
			byTask: byTask(list, live.now),
			list
		};
	});
	/** A rail row's ×: its notifications are handled, on every device, with Undo. */
	function dismissFleet(list: FleetNotification[], what: string) {
		const token = data.sessionToken;
		void clearNotifications(list, false, token).then((r) => {
			if (r.ok)
				undo.show(`Dismissed ${what}`, () => {
					for (const n of list) void setNotifyState(n, 'open', token);
				});
		});
	}
	$effect(() => aliases.load());
	const labels = $derived(projectLabels(fleet?.projects ?? [], aliases.names));

	// ---- New task conversations (lib/chat/specs.ts) ----
	// Only while New task is on (Settings → Experimental features); off, a spec- thread reads as any other.
	const newTaskOn = $derived(!!data.features?.newTask);
	const specId = $derived(newTaskOn && !focus && isSpecTopic(thread) ? thread : null);
	const spec = $derived(specs.get(specId));
	const chatItems = $derived(firstmateChat.chat.items);
	const news = $derived(specNews(chatItems));
	/** A conversation's draft: the newest in the chat, else the one kept. */
	function draftOf(id: string) {
		const seen = news.drafts.get(id)?.body;
		const body = seen ?? specs.get(id)?.draft ?? null;
		return body ? parseDraft(body) : null;
	}
	const specDraft = $derived(specId ? draftOf(specId) : null);
	const specReady = $derived(readiness(specDraft));
	const specName = $derived(specTitle(spec, specDraft));
	const specFilesNow = $derived(specId ? specFiles(chatItems, specId) : []);
	const specProjects = $derived(
		(fleet?.projects ?? [])
			.filter((p) => p.registered)
			.map((p) => ({ id: p.id, label: labels.get(p.id)?.label ?? p.name }))
	);
	const specRows = $derived<SpecRow[] | null>(
		newTaskOn && specs.available
			? specs.open.map((s) => {
					const r = readiness(draftOf(s.id));
					return {
						id: s.id,
						title: specTitle(s, draftOf(s.id)),
						project: s.project,
						createdAt: s.createdAt,
						filled: r.filled,
						open: r.open,
						ready: r.ready,
						state: s.taskId ? 'linked' : s.askedAt ? 'asked' : null
					};
				})
			: null
	);
	// Firstmate's session, as the chat sends to it: typed into it, else its inbox.
	const fmSession = $derived(firstmateChat.session);
	const via = $derived(
		fmSession?.canSend
			? ('session' as const)
			: fmSession?.state === 'external' && currentHealth()?.messaging.available
				? ('inbox' as const)
				: null
	);
	// After Firstmate restarted, the draft so far goes with the next message in the conversation.
	const sendContext = $derived(
		specId && spec?.draft && !heardThisSession(chatItems, specId)
			? carriedDraft(specId, spec.draft)
			: null
	);
	let specCreating = $state(false);
	let draftShown = $state(false);
	async function newTask() {
		const id = await specs.create(data.sessionToken);
		if (!id) {
			specs.say('A new task conversation could not be started.');
			return;
		}
		draftShown = false;
		pickThread(id);
		if (!wide) railOpen = false;
	}
	async function sendCreate(ask: {
		title: string;
		project: string;
		start: 'prototype' | 'build' | 'scout';
		brief: string;
		decisions: string[];
		files: import('$lib/chat/attachments').Attachment[];
		after: 'remove' | 'keep';
	}): Promise<boolean> {
		if (!specId || !via) return false;
		const text = withThread(createMessage({ id: specId, ...ask }), specId);
		const r = await firstmateChat.send(text, via, data.sessionToken, firstmateChat.working);
		if (!r.ok) return false;
		await specs.update(
			specId,
			{
				askedAt: new Date().toISOString(),
				after: ask.after,
				project: ask.project,
				title: ask.title
			},
			data.sessionToken
		);
		return true;
	}
	// Each conversation's newest draft is kept, so it survives Firstmate's restarts.
	$effect(() => {
		if (!specs.loaded) return;
		for (const [id, d] of news.drafts) {
			const s = untrack(() => specs.get(id));
			if (!s || s.draft === d.body || (s.draftAt && s.draftAt >= d.at)) continue;
			void specs.update(
				id,
				{ draft: d.body.slice(0, DRAFT_MAX), draftAt: d.at },
				data.sessionToken
			);
		}
	});
	// Firstmate linked the task it made: removed (with Undo) or kept as the captain chose, and shown.
	$effect(() => {
		if (!specs.loaded) return;
		for (const [id, task] of news.links) {
			const s = untrack(() => specs.get(id));
			if (!s || s.taskId) continue;
			const remove = s.after === 'remove' && s.status === 'open';
			void specs.update(
				id,
				{ taskId: task, ...(remove ? { status: 'removed' } : {}) },
				data.sessionToken
			);
			if (remove)
				specs.say('Conversation removed. Its spec, decisions and files are on the task.', id);
			if (untrack(() => specId) === id) untrack(() => focusOn(task));
		}
	});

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

	// Narrow: the chat alone, the rail as a sheet. Wide: a docked rail, resizable, its width remembered.
	let wide = $state(true);
	let railOpen = $state(true);
	// Wide and focused: the chat, and beside it the task's panel, its tab the switch (the Overview,
	// the logbook, by default; it stands in for the task's own overview there too).
	const split = $derived(wide && !!focus);
	const panelTab = $derived(tab === FIRSTMATE_TAB || tab === 'overview' ? PASSAGE_TAB : tab);
	const panelSwitches = $derived(focusTask ? panelTabs(switches) : []);
	// Wide, the rail stays docked in full beside the chat, a task focused or not.
	const railDocked = $derived(wide && railOpen);
	// Too little room for the chat beside the panel (a full rail on a laptop): the panel
	// folds to its strip on its own, until the captain unfolds it anyway.
	let focusWidth = $state(0);
	let unfoldedAnyway = $state(false);
	const cramped = $derived(focusWidth > 0 && focusWidth < 840);
	const panelFolded = $derived(homeLayout.logbookFolded || (cramped && !unfoldedAnyway));
	function foldPanel(folded: boolean) {
		unfoldedAnyway = !folded && cramped;
		homeLayout.foldLogbook(folded);
	}
	/** A tab shown in the panel, unfolded if it was folded. */
	function showPanel(next: string) {
		if (panelFolded) foldPanel(false);
		pickTab(next === PASSAGE_TAB ? FIRSTMATE_TAB : next);
	}
	function toggleRail() {
		railOpen = !railOpen;
	}

	// Esc closes what it is in first: the task's panel, or a task's view over the chat (back to
	// its chat); else, like ⌥0, reads everything again. ⌥1–9 focus the rail's first nine cards.
	function keydown(e: KeyboardEvent) {
		const target = e.target as Element | null;
		if (target?.closest?.('[data-firstmate-terminal]')) return;
		if (e.key === 'Escape' && focus && !e.defaultPrevented) {
			const typing = target?.closest?.(
				'input, textarea, select, [contenteditable="true"], [role="dialog"]'
			);
			if (typing) return;
			e.preventDefault();
			if (split && !panelFolded && target?.closest?.('[data-task-panel]')) foldPanel(true);
			else if (!split && tab !== FIRSTMATE_TAB) pickTab(FIRSTMATE_TAB);
			else focusOn(null);
			return;
		}
		if (!e.altKey || e.metaKey || e.ctrlKey) return;
		if (e.code === 'KeyN' && newTaskOn && specs.available) {
			e.preventDefault();
			void newTask();
			return;
		}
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
		const refresh = () => newTaskOn && void specs.refresh();
		refresh();
		const again = () => document.visibilityState === 'visible' && refresh();
		document.addEventListener('visibilitychange', again);
		return () => {
			mq.removeEventListener('change', sync);
			document.removeEventListener('visibilitychange', again);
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
		onDismissFleet={dismissFleet}
		onFleet={(topic) => {
			pickThread(thread === topic && !focus ? null : topic);
			if (!wide) railOpen = false;
		}}
		onHealth={() => {
			pickThread(thread === HEALTH && !focus ? null : HEALTH);
			if (!wide) railOpen = false;
		}}
		specs={specRows}
		specActive={specId}
		onSpec={(id) => {
			draftShown = false;
			pickThread(specId === id ? null : id);
			if (!wide) railOpen = false;
		}}
		onNewTask={() => void newTask()}
		{onClose}
		side={homeLayout.side}
		onSwap={onClose ? undefined : () => homeLayout.swap()}
		onHide={onClose ? undefined : () => (railOpen = false)}
	/>
{/snippet}

{#snippet specHeader()}
	{#if spec}
		<SpecHeader
			{spec}
			title={specName}
			ready={specReady}
			projects={specProjects}
			{wide}
			onRename={(title) => void specs.update(spec.id, { title }, data.sessionToken)}
			onProject={(project) => void specs.update(spec.id, { project }, data.sessionToken)}
			onCreate={() => (specCreating = true)}
			onRemove={() => {
				const id = spec.id;
				void specs.remove(id, data.sessionToken).then((ok) => ok && pickThread(null));
			}}
			onRestore={() => void specs.update(spec.id, { status: 'open' }, data.sessionToken)}
			onOpenTask={(id) => focusOn(id)}
			onDraft={() => (draftShown = true)}
		/>
	{/if}
{/snippet}

{#snippet specEmpty()}
	<div class="max-w-xl py-14" data-spec-empty>
		<h2 class="font-title text-[2rem] leading-tight">A new <em class="text-gold">task</em></h2>
		<p class="mt-3 text-[0.95rem] leading-relaxed text-muted-foreground">
			Talk an idea through with Firstmate before it becomes a task, for as long as it takes: come
			back to it any time, and use skills here as in the rest of the chat, such as
			<code>/brainstorming</code>. Firstmate keeps a draft spec beside the chat as you go. Nothing
			starts until you press <b>Create task from this</b>; afterwards the conversation can go, and
			what matters stays on the task.
		</p>
	</div>
{/snippet}

{#snippet draftSheet(onClose?: () => void)}
	{#if spec}
		<SpecDraftSheet
			{spec}
			draft={specDraft}
			ready={specReady}
			files={specFilesNow}
			taskTitle={tasks.find((t) => t.id === spec.taskId)?.shortTitle ?? null}
			onCreate={() => (specCreating = true)}
			onOpenTask={(id) => focusOn(id)}
			{onClose}
		/>
	{/if}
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
			onTellFleet={live.notifications?.on
				? () => (composerBus.mention = { fleet: true })
				: undefined}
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

{#snippet logbook(tabbed = false)}
	{#if focusTask}
		<TaskLogbook
			task={focusTask}
			detail={focusDetail.id === focusTask.id ? focusDetail.detail : null}
			tabs={switches}
			{tabbed}
			onTab={split ? showPanel : pickTab}
		/>
	{/if}
{/snippet}

{#snippet panelStrip()}
	<TaskPanelTabs
		tabs={panelSwitches}
		active={panelTab}
		{fresh}
		folded={panelFolded}
		widened={homeLayout.panelWidened}
		onTab={showPanel}
		onFold={foldPanel}
		onWiden={(w) => homeLayout.widenPanel(w)}
	/>
{/snippet}

{#snippet cover()}
	{#if focus && seed}
		<div
			bind:this={coverScroller}
			class="[container-type:size] no-scrollbar h-full overflow-y-auto"
			data-focus-switch={tab}
		>
			{#if tab === PASSAGE_TAB}{@render logbook(true)}{/if}
			<div hidden={tab === PASSAGE_TAB}>{@render taskView()}</div>
		</div>
	{/if}
{/snippet}

<!-- The task rail docks left (the default) or right of the chat, as the captain set it. -->
<main class="flex min-h-0 flex-1 {homeLayout.side === 'left' ? 'flex-row-reverse' : ''}">
	<div class="flex min-h-0 min-w-0 flex-1" bind:clientWidth={focusWidth}>
		<div class="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
			<Chat
				token={data.sessionToken}
				railOpen={railDocked}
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
				onTaskTab={split ? showPanel : pickTab}
				onToggleRail={toggleRail}
				header={specId ? specHeader : undefined}
				threadEmpty={specId ? specEmpty : undefined}
				sendContext={specId ? sendContext : null}
				sendHint={specId ? 'Talk it through · / for skills like /brainstorming' : null}
			/>
		</div>
		{#if wide && specId && spec}
			<!-- The conversation's draft spec, beside the chat. -->
			<ResizableRail
				storageKey="wheelhouse-spec-draft-w"
				label="Resize the draft spec"
				defaultWidth={420}
				side="right"
				class="bg-panel"
			>
				{@render draftSheet()}
			</ResizableRail>
		{/if}
		{#if split && focusTask}
			<!-- The task's panel: its tabs across the top, the open tab under them; folded, a spine of them. -->
			{#if panelFolded}
				<div class="h-full shrink-0 border-l" data-task-panel="folded">{@render panelStrip()}</div>
			{:else}
				<ResizableRail
					storageKey="wheelhouse-logbook-w"
					label="Resize the task's panel"
					defaultWidth={540}
					side="right"
					class="bg-panel"
					widened={homeLayout.panelWidened ? 'max(30rem, calc(100% - 22.5rem))' : null}
					onwiden={() => homeLayout.widenPanel(!homeLayout.panelWidened)}
				>
					<div class="flex h-full min-h-0 flex-col" data-task-panel={panelTab}>
						{@render panelStrip()}
						<section
							id="panel-view"
							class="flex min-h-0 min-w-0 flex-1 flex-col"
							aria-label="The task's {panelSwitches.find((s) => s.id === panelTab)?.label ??
								'view'}"
						>
							<div class="min-h-0 flex-1" hidden={panelTab !== PASSAGE_TAB}>
								{@render logbook()}
							</div>
							<!-- The task's views stay drawn behind the Overview, so a live preview keeps running.
							     Sized as a container, so a view can fill it (the live preview). -->
							{#if seed}
								<div
									bind:this={coverScroller}
									class="[container-type:size] no-scrollbar min-h-0 flex-1 overflow-y-auto"
									hidden={panelTab === PASSAGE_TAB}
									data-focus-switch={panelTab}
								>
									{@render taskView()}
								</div>
							{/if}
						</section>
					</div>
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
	{/if}
</main>

{#if spec}
	<SpecCreate
		bind:open={specCreating}
		{spec}
		title={specName}
		draft={specDraft}
		files={specFilesNow}
		projects={specProjects}
		canSend={via
			? null
			: 'Firstmate is not running here, so it cannot be asked to create the task.'}
		onSend={sendCreate}
	/>
{/if}

{#if !wide && specId && spec && draftShown}
	<div class="fixed inset-0 z-40 bg-background" transition:fly={{ y: 40, duration: 200 }}>
		{@render draftSheet(() => (draftShown = false))}
	</div>
{/if}

{#if specs.toast}
	{@const t = specs.toast}
	<div
		class="fixed bottom-24 left-1/2 z-50 flex w-[min(92vw,30rem)] -translate-x-1/2 items-center gap-3 rounded-lg border bg-background px-4 py-3 text-sm shadow-xl"
		role="status"
		data-spec-toast
	>
		<span class="min-w-0 flex-1">{t.text}</span>
		{#if t.undo}
			<button
				type="button"
				class="flex shrink-0 cursor-pointer items-center gap-1.5 font-medium text-gold hover:underline"
				onclick={() => void specs.undo(data.sessionToken)}
				data-spec-undo><Undo2 class="size-4" aria-hidden="true" />Undo</button
			>
		{/if}
		<button
			type="button"
			class="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
			aria-label="Dismiss"
			onclick={() => (specs.toast = null)}><X class="size-4" /></button
		>
	</div>
{/if}

{#if railOpen && !wide}
	<button
		class="fixed inset-0 z-40 bg-black/40"
		aria-label="Close the tasks"
		onclick={() => (railOpen = false)}
	></button>
	<div
		class="fixed inset-y-0 left-0 z-50 w-[min(24rem,90vw)] border-r bg-panel shadow-xl"
		transition:fly={{ x: -320, opacity: 1, duration: 220 }}
	>
		{@render taskRailView(() => (railOpen = false))}
	</div>
{/if}
