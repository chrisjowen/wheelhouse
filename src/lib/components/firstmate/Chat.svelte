<script lang="ts">
	import { mateName } from '$lib/client/matenames.svelte';
	import DocChips from '$lib/components/wh/docs/DocChips.svelte';
	import { tick, untrack, type Snippet } from 'svelte';
	import { page } from '$app/state';
	import {
		ArrowDown,
		AudioLines,
		Bell,
		ChevronDown,
		ChevronRight,
		CircleCheck,
		CircleX,
		Eraser,
		Hand,
		KeyRound,
		LoaderCircle,
		Maximize2,
		MessageCircleQuestion,
		Minimize2,
		ArrowLeftRight,
		PanelLeft,
		PanelRight,
		Reply,
		ThumbsUp,
		RotateCw,
		Search,
		SquareTerminal,
		Upload,
		X
	} from '@lucide/svelte';
	import { parseAttachments, UPLOAD_MAX_BYTES } from '$lib/chat/attachments';
	import { liveCall } from '$lib/client/livecall.svelte';
	import { readBrief } from '$lib/live/briefing';
	import LiveBrief from './live/LiveBrief.svelte';
	import { attachments } from '$lib/client/attach.svelte';
	import SentFiles from './SentFiles.svelte';
	import type { ChatApp as ChatAppView } from '$lib/apps/types';
	import {
		chatDecisions,
		decisionFor,
		placeDecisions,
		type ChatDecision as Decision
	} from '$lib/chat/decisions';
	import { parseDiscuss, pendingThreads, threads } from '$lib/chat/discuss';
	import { duration, finishedMcpCalls, type Item } from '$lib/chat/fold';
	import { isBriefing } from '$lib/chat/briefing';
	import { answerText, chatForms, dismissText } from '$lib/chat/forms';
	import { storedText, vaultAsks, vaultRequests, type VaultRequest } from '$lib/chat/vaultrequest';
	import { allHands } from '$lib/chat/allhands';
	import { markdown } from '$lib/chat/markdown';
	import { pendingLabel } from '$lib/chat/outbox';
	import { previewCards, previewOf } from '$lib/chat/previews';
	import {
		clearedStart,
		itemOf,
		previewKey,
		sameWhile,
		tagKey,
		windowStart,
		WINDOW_STEP
	} from '$lib/chat/window';
	import { chipLabel, parseRefs } from '$lib/chat/refs';
	import {
		cardTag,
		parseMarkers,
		parseThread,
		tagChat,
		threadRows,
		topicName,
		UNSORTED,
		UNSORTED_TAG,
		type Tag,
		type TaggedSection
	} from '$lib/chat/topics';
	import { chatTags } from '$lib/client/chattags.svelte';
	import { chatSeen } from '$lib/client/chatseen.svelte';
	import { pins } from '$lib/client/pins.svelte';
	import { chatThreads } from '$lib/client/chatthreads.svelte';
	import { aliases } from '$lib/client/aliases.svelte';
	import { hue as hueOf, projectLabels } from '$lib/projectnames';
	import { parseReply, quotes, snippetOf, type ReplyTo } from '$lib/chat/reply';
	import { chatApps } from '$lib/client/apps';
	import { act, firstmateChat } from '$lib/client/chat.svelte';
	import { enterFullscreen, leaveFullscreen } from '$lib/client/fullscreen.svelte';
	import { inbox } from '$lib/client/inbox.svelte';
	import { openedDecisions } from '$lib/client/opened.svelte';
	import { reactions } from '$lib/client/reactions.svelte';
	import { cleared } from '$lib/client/cleared.svelte';
	import { reactionText } from '$lib/chat/reaction';
	import { composerBus } from './bus.svelte';
	import { currentHealth, currentMessages, live } from '$lib/client/live.svelte';
	import type { DecisionForm as DecisionFormT, FormAnswer } from '$lib/decisionform';
	import { HARNESS_NAMES } from '$lib/harness';
	import { terminalWait } from '$lib/bell';
	import type { InboxView } from '$lib/inbox';
	import type { ChatSearchHit, Project, TaskSummary } from '$lib/types';
	import { matchBridgeCards } from '$lib/plugins/blocks';
	import type { SlotEntry } from '$lib/plugins/types';
	import Blocks from '$lib/components/wh/plugins/Blocks.svelte';
	import LinkedText from '$lib/components/wh/LinkedText.svelte';
	import MenuButton from '$lib/components/wh/MenuButton.svelte';
	import NotificationsBell from '$lib/components/wh/bell/NotificationsBell.svelte';
	import Activity from './Activity.svelte';
	import AllHandsCard from './AllHandsCard.svelte';
	import Avatar from './Avatar.svelte';
	import ChatApp from './ChatApp.svelte';
	import ChatDecisionCard from './ChatDecision.svelte';
	import { calls } from '$lib/client/calls.svelte';
	import { progressRuns, type ProgressRun } from '$lib/chat/progress';
	import { escalated } from '$lib/inbox';
	import FeedbackBatch from './FeedbackBatch.svelte';
	import { chatBatches, placeBatches, type ChatBatch } from '$lib/chat/batches';
	import ChatPreview from './ChatPreview.svelte';
	import SoundingsChatCard from './SoundingsChatCard.svelte';
	import SoundingsAskCard from './SoundingsAskCard.svelte';
	import OnItLine from './OnItLine.svelte';
	import type { SoundingsCard } from '$lib/soundings';
	import { askId, otherAsks, type SoundingsAsk } from '$lib/chat/soundings';
	import PreviewWindow from '$lib/components/wh/PreviewWindow.svelte';
	import { liveReviewOn } from '$lib/client/livereview.svelte';
	import type { Box } from '$lib/motion';
	import ChatSearch from './ChatSearch.svelte';
	import Composer from './Composer.svelte';
	import DecisionForm from './DecisionForm.svelte';
	import MenuCard from './MenuCard.svelte';
	import PickerCard from './PickerCard.svelte';
	import QuestionCard from './QuestionCard.svelte';
	import SignInCard from './SignInCard.svelte';
	import Terminal from './Terminal.svelte';
	import TerminalNotice from './TerminalNotice.svelte';
	import ThreadTag from './ThreadTag.svelte';
	import Lanes, { type Lane, type LaneTask } from './Lanes.svelte';
	import VaultAdd from './VaultAdd.svelte';

	/**
	 * The conversation with Firstmate, rendered from its live transcript: the
	 * captain's messages, Firstmate's replies, its work folded into one line per
	 * run, its questions as buttons, and a way out of any Claude Code menu (such
	 * as /mcp's) the chat cannot use. A tool call to a plugin's MCP server
	 * whose tool has an app shows that app under its message, expanded until the
	 * captain collapses it. Any message can be replied to, as in WhatsApp, with
	 * its quote carried in the text sent (see lib/chat/reply.ts). The captain's
	 * attached files show as a card under their message (SentFiles), and files
	 * dropped on the chat are attached to the next one. Quiet background checks
	 * are kept out of it. The composer types into the session, but not while a menu is open; the
	 * terminal drawer shows the session's own screen.
	 *
	 * A task's live preview shows as a card under the reply about it (a landed
	 * one once its work has merged; lib/chat/previews.ts). Every decision in the
	 * inbox shows as a card of its own at the time it was asked, answered from
	 * there as on the Decisions page and folded to its answer after
	 * (lib/chat/decisions.ts); its Discuss thread holds the captain's questions
	 * about it and Firstmate's replies, which the conversation leaves out
	 * (lib/chat/discuss.ts). A reply of Firstmate's that ends with a
	 * decision-form block shows that form under its words, answered with a chat
	 * message naming what the captain decided (lib/chat/forms.ts).
	 *
	 * A call waiting on the captain is drawn in full in one place only, On
	 * deck: here it is a pointer line ("Asked you: … With you ›") that brings
	 * it into view there, unless the captain brought it into the chat (Chat
	 * about this, or talking about it here), or Firstmate asked it here with
	 * its own options. Firstmate's routine progress (its supervision
	 * rounds' reports) folds, a run at a time, into one line that opens in
	 * place (lib/chat/progress.ts).
	 *
	 * Every message and card is tagged with its thread, a project or a topic
	 * (lib/chat/topics.ts), and the tag moves it to another. Picking a thread
	 * in the header's project switcher reads the chat one thread at a time: the
	 * others are left out, or folded to a line per run, and what the captain
	 * sends from there is sent in that thread. The chat's threads, with their
	 * counts, are offered there (lib/client/chatthreads.svelte.ts).
	 *
	 * At sea (routes/sea) reads it one task at a time, as that task's stream
	 * (`stream`): only the task's messages and cards, its latest few (`latest`)
	 * with the rest a "Show earlier" away, and what the captain sends from there
	 * sent in that task's thread. Everything else is the chat as it is here.
	 *
	 * The chat runs on past Firstmate's restarts: scrolling to the top reads
	 * back through Wheelhouse's chat archive (lib/server/chatarchive), earlier
	 * sessions included, each after a divider, and the search in the session bar
	 * looks through all of it (ChatSearch).
	 */
	let {
		token,
		railOpen,
		railSide = 'right',
		onToggleRail,
		onSwapRail,
		waiting = 0,
		now,
		pluginEntries = [],
		tasks = [],
		projects = [],
		thread = null,
		onPickThread,
		stream: taskStream = null,
		latest = 0,
		head
	}: {
		token: string;
		railOpen?: boolean;
		/** Which side of the chat the On deck rail docks to. */
		railSide?: 'left' | 'right';
		/** Shows or hides On deck; without it there is no button. */
		onToggleRail?: () => void;
		/** Moves the rail to the chat's other side; without it there is no button. */
		onSwapRail?: () => void;
		/** Items waiting on the captain, for the rail button's dot. */
		waiting?: number;
		now: number;
		/** Plugin entries for the fleet, whose bridge.card cards follow replies that link them. */
		pluginEntries?: SlotEntry[];
		/** The fleet's tasks, whose live previews follow the replies about them. */
		tasks?: TaskSummary[];
		/** The fleet's projects, for the cards' project names. */
		projects?: Project[];
		/** The thread being read (a project id, a topic or Unsorted), or null for all. */
		thread?: string | null;
		/** Picks the thread to read; without it the chat keeps the choice itself. */
		onPickThread?: (topic: string | null) => void;
		/** One task's stream: the chat narrowed to that task (in its project's thread), without lanes. */
		stream?: { topic: string; task: string } | null;
		/** In a stream, how many of its latest messages and cards show before "Show earlier"; 0 for all. */
		latest?: number;
		/** Drawn under the session bar in place of the lanes: a stream's own heading. */
		head?: Snippet;
	} = $props();

	const session = $derived(firstmateChat.session);
	const chat = $derived(firstmateChat.chat);
	const items = $derived(chat.items);
	const lastItem = $derived(items[items.length - 1]);
	const working = $derived(firstmateChat.working);
	// Live mode: a call with a discussion crew member on a screen of its own (LiveView). All the
	// chat shows of it is the Captain's briefing it sends.
	const picker = $derived(session?.canSend ? session.picker : null);
	const menu = $derived(session?.canSend ? session.menu : null);
	const signIn = $derived(session?.canSend ? (session.signIn ?? null) : null);
	// Waiting on the captain in its terminal: never silent, always a notice.
	const inTerminal = $derived(session?.canSend ? terminalWait(session) : null);
	const tool = $derived(HARNESS_NAMES[session?.harness ?? 'claude']);
	const waitingOnAnswer = $derived(!!picker || !!menu || !!signIn || !!inTerminal);
	// Nothing is typed into a menu, where Enter would choose for the captain, or into a screen the chat cannot read.
	const held = $derived(
		picker
			? 'Answer the question above to send your message.'
			: signIn
				? `Sign in to ${tool} above to send your message.`
				: inTerminal
					? 'Firstmate is waiting for you in its terminal. Open it and answer there to send your message.'
					: menu
						? 'Close the menu above to send your message.'
						: null
	);
	const canSend = $derived(session?.canSend === true);
	// A session elsewhere cannot be typed into; its inbox still takes messages.
	const via = $derived(
		canSend
			? ('session' as const)
			: session?.state === 'external' && currentHealth()?.messaging.available
				? ('inbox' as const)
				: null
	);

	// Decisions, from the live inbox (the page's own until it is read), each at the time it was asked.
	const inboxView = $derived(inbox.view(page.data.inbox as InboxView | undefined));
	// A question Firstmate is settling itself shows once the captain opened it here or talked about it.
	$effect(() => openedDecisions.load());
	const opened = $derived(
		new Set([
			...openedDecisions.ids,
			...(composerBus.decision ? [composerBus.decision] : []),
			...items.flatMap((it) => {
				const d = it.kind === 'user' ? parseDiscuss(it.text) : null;
				return d ? [d.cardId] : [];
			}),
			...firstmateChat.pending.flatMap((p) => {
				const d = parseDiscuss(p.text);
				return d ? [d.cardId] : [];
			})
		])
	);
	const decisions = $derived(
		inboxView?.available
			? chatDecisions(inboxView.cards, inboxView.answered ?? [], inbox.pending, opened)
			: []
	);
	const allPlaced = $derived(placeDecisions(items, decisions));
	// Feedback lists sent from a preview, from Wheelhouse's record of what it sent.
	const batches = $derived(placeBatches(items, chatBatches(currentMessages()?.messages ?? [])));
	// Soundings reports that want a look: Wheelhouse's own cards, never sent to Firstmate by themselves.
	const sounded = $derived(placeBatches(items, live.soundings.cards));
	// What the captain asked Firstmate from Soundings, followed by Wheelhouse's record of what it sent.
	const sentById = $derived(
		new Map((currentMessages()?.messages ?? []).map((m) => [m.requestId, m]))
	);
	const soundingsAsks = $derived(
		placeBatches(
			items,
			live.soundings.on ? otherAsks(currentMessages()?.messages ?? [], live.soundings.cards) : []
		)
	);
	// Only the decisions drawn hold threads, so a question is never hidden without its card.
	const shown = $derived([...[...allPlaced.before.values()].flat(), ...allPlaced.end]);
	const decisionIds = $derived(new Set(shown.map((d) => d.head.cardId)));
	const discussed = $derived(threads(items, decisionIds));
	const asking = $derived(pendingThreads(firstmateChat.pending));
	// A question asked again after an answer shows twice; its thread sits with the newest card.
	const threadOwner = $derived.by(() => {
		// Rebuilt from scratch on each change, never mutated afterwards: a plain Map.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const owner = new Map<string, string>();
		for (const d of shown) {
			const held = owner.get(d.head.cardId);
			if (!held || !shown.find((x) => x.id === held)?.card) owner.set(d.head.cardId, d.id);
		}
		return owner;
	});
	// The captain's questions about a decision show in its thread, not in the conversation.
	const chatPending = $derived(
		firstmateChat.pending.filter((p) => {
			const d = parseDiscuss(p.text);
			return !d || !decisionIds.has(d.cardId);
		})
	);
	// Wheelhouse's own pages are never previews: its port, when it is opened on this computer.
	const ownPort = $derived(
		typeof location !== 'undefined' && ['127.0.0.1', 'localhost'].includes(location.hostname)
			? location.port || (location.protocol === 'https:' ? '443' : '80')
			: null
	);
	// Placed again only when something placing reads of the tasks changes, not on every fleet push;
	// the cards drawn still show each task as it is now.
	const previewTasks = sameWhile<TaskSummary[]>(previewKey);
	const placedPreviews = $derived(previewCards(items, previewTasks(tasks), ownPort));
	const previews = $derived.by(() => {
		const now = new Map(tasks.map((t) => [t.id, t]));
		return new Map(
			[...placedPreviews].map(([part, cards]) => [
				part,
				cards.map((c) => (c.task ? { ...c, task: now.get(c.task.id) ?? c.task } : c))
			])
		);
	});
	const projectName = (id: string | null) =>
		!id || id === 'unassigned' ? null : (projects.find((p) => p.id === id)?.name ?? id);

	// Forms Firstmate asked in the conversation, answered from the transcript, the inbox record and messages being sent.
	const forms = $derived(
		chatForms(items, discussed.hidden, firstmateChat.pending, currentMessages()?.messages ?? [])
	);
	// A form that names a held decision by its id is that decision's card, shown where Firstmate
	// asked it, in the same state as on the Decisions page; its latest asking holds it, and an
	// earlier one folds to a line pointing at it.
	const formLinks = $derived.by(() => {
		// Rebuilt from scratch on each change, never mutated afterwards: plain Maps.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const linked = new Map<string, Decision>();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const earlier = new Map<string, Decision>();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const taken = new Map<string, string>();
		for (const [partId, f] of forms) {
			const d = decisionFor(f.id, decisions);
			if (!d) continue;
			const before = taken.get(d.id);
			if (before) {
				linked.delete(before);
				earlier.set(before, d);
			}
			linked.set(partId, d);
			taken.set(d.id, partId);
		}
		return { linked, earlier };
	});
	const linked = $derived(formLinks.linked);
	const linkedIds = $derived(new Set([...linked.values()].map((d) => d.id)));
	// The decisions shown at their own time: those not shown where a form asked them.
	const placed = $derived({
		before: new Map(
			[...allPlaced.before]
				.map(([i, ds]) => [i, ds.filter((d) => !linkedIds.has(d.id))] as const)
				.filter(([, ds]) => ds.length)
		),
		end: allPlaced.end.filter((d) => !linkedIds.has(d.id))
	});
	/** A reply's words as its bubble shows them: without the form it ends with, its secret requests, its All hands card, or its thread markers. */
	const replyWords = (part: { id: string; text: string }) =>
		parseMarkers(vaultRequests(allHands(forms.get(part.id)?.words ?? part.text).words).words)
			.map((s) => s.text)
			.join('\n\n');
	// The All hands card shows only while All hands is on (Settings → Experimental); its block never shows as text.
	const allHandsOn = $derived(
		!!(page.data.features as { allHands?: boolean } | undefined)?.allHands
	);
	/** Firstmate's Markdown, without the secret requests and All hands card that show as cards under it. */
	const md = (text: string) =>
		markdown(vaultRequests(allHands(text).words).words, { docLinks: true });

	// Secrets Firstmate asked for in its replies (lib/chat/vaultrequest.ts), stored or not yet.
	const asks = $derived(vaultAsks(items, firstmateChat.pending, currentMessages()?.messages ?? []));
	// The Add a secret popup: opened only by the captain, from the key button or a request's card.
	let vaultOpen = $state(false);
	let vaultAsk = $state<VaultRequest | null>(null);
	/** A stored secret Firstmate could not be told about, until dismissed. */
	let vaultNotice = $state<string | null>(null);
	function addSecret(ask: VaultRequest | null) {
		vaultAsk = ask;
		vaultNotice = null;
		vaultOpen = true;
	}
	/** Tell Firstmate a secret is stored: its name and who can use it, never its value. */
	function secretStored(name: string, granted: string[]) {
		const text = storedText(name, granted);
		if (via && !held) {
			void firstmateChat.send(text, via, token, working && !waitingOnAnswer);
			return;
		}
		vaultNotice = `${text} Firstmate was not told: ${held ?? 'there is no Firstmate session to send to.'}`;
	}

	// Threads: every message and card tagged with its project or topic (lib/chat/topics.ts).
	$effect(() => {
		chatTags.load();
		aliases.load();
	});
	let ownThread = $state<string | null>(null);
	const current = $derived(taskStream ? taskStream.topic : onPickThread ? thread : ownThread);
	const pickThread = (topic: string | null) => {
		if (onPickThread) onPickThread(topic);
		else ownThread = topic;
	};
	// Lanes: one per thread over the chat, each with its tasks.
	$effect(() => {
		chatSeen.load();
		pins.load();
	});
	/** The task a lane is narrowed to ('-' for its messages about no task), kept with its lane. */
	let taskFilter = $state<{ topic: string; task: string } | null>(null);
	const currentTask = $derived(
		taskStream
			? taskStream.task
			: taskFilter && taskFilter.topic === current
				? taskFilter.task
				: null
	);
	/** A tag's name shows its thread, and its task. */
	function showThread(topic: string, task: string | null) {
		taskFilter = task ? { topic, task } : null;
		if (topic !== current) pickThread(topic);
	}
	/**
	 * A task's name as a tag shows it: its title up to a colon or a bracket, else its id
	 * (a second mate's own question is tagged with the second mate: its display name).
	 */
	const taskName = (id: string) => {
		if (id === '-') return 'General';
		const title = tasks.find((t) => t.id === id)?.shortTitle;
		if (!title) return mateName(id);
		const cut = title.search(/: | \(/);
		return cut >= 8 ? title.slice(0, cut) : title;
	};
	// Tagged again only when something tagging reads of the tasks changes, not on every fleet push.
	const tagTasks = sameWhile<TaskSummary[]>(tagKey);
	const tagged = $derived(tagChat(items, tagTasks(tasks), projects, chatTags.retags));
	const labels = $derived(projectLabels(projects, aliases.names));
	const threadName = (topic: string) =>
		topic === UNSORTED ? 'Unsorted' : (labels.get(topic)?.label ?? topicName(topic));
	const threadHue = (topic: string) =>
		topic === UNSORTED ? null : (labels.get(topic)?.hue ?? hueOf(topic));
	const decisionTag = (d: Decision) =>
		cardTag(
			`decision:${d.head.cardId}`,
			d.head.projectId,
			'decision',
			chatTags.retags,
			d.head.taskId
		);
	const soundingsTag = (c: Pick<SoundingsCard, 'id'>) =>
		cardTag(`soundings:${c.id}`, null, 'task', chatTags.retags);
	const batchTag = (b: ChatBatch) =>
		cardTag(
			`batch:${b.id}`,
			tasks.find((t) => t.id === b.batch.taskId)?.projectId,
			'task',
			chatTags.retags,
			b.batch.taskId
		);
	const previewTag = (taskId: string, projectId: string) =>
		cardTag(`preview:${taskId}`, projectId, 'task', chatTags.retags, taskId);
	/** A thread and task as one key: `<topic>/<task>`, `<topic>/-` for none. */
	const threadKey = (t: Pick<Tag, 'topic' | 'task'>) => `${t.topic}/${t.task ?? '-'}`;
	/** Every thread (and task) a message is about: a reply's sections and preview cards, else its own. */
	function itemThreads(it: Item): Tag[] {
		if (it.kind === 'user') return [tagged.users.get(it.id) ?? UNSORTED_TAG];
		if (it.kind !== 'turn') return [UNSORTED_TAG];
		// Rebuilt on each call, never kept: a plain Map.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const out = new Map<string, Tag>();
		const add = (t: Tag) => out.set(threadKey(t), t);
		for (const p of it.parts) {
			if (p.kind !== 'text') continue;
			for (const sec of tagged.parts.get(p.id) ?? []) if (!sec.intro) add(sec.tag);
			for (const pv of placedPreviews.get(p.id) ?? [])
				if (pv.task) add(previewTag(pv.task.id, pv.task.projectId));
		}
		if (!out.size) add(tagged.turns.get(it.id) ?? UNSORTED_TAG);
		return [...out.values()];
	}
	/** Every message and card in the order drawn, with its threads (and tasks), and whether the captain sent it. */
	const entries = $derived.by(() => {
		const out: {
			key: string;
			topics: string[];
			threads: Tag[];
			at: string | null;
			needs: boolean;
			mine: boolean;
		}[] = [];
		const push = (key: string, threads: Tag[], at: string | null, needs: boolean, mine = false) =>
			out.push({
				key,
				topics: [...new Set(threads.map((t) => t.topic))],
				threads,
				at,
				needs,
				mine
			});
		const decision = (d: Decision) =>
			push(`d:${d.id}`, [decisionTag(d)], d.head.askedAt, !!d.card && !d.answer);
		const batch = (b: ChatBatch) => push(`b:${b.id}`, [batchTag(b)], b.at, false);
		const sounding = (c: SoundingsCard) => push(`s:${c.id}`, [soundingsTag(c)], c.at, false);
		const ask = (a: SoundingsAsk) => push(`s:${a.id}`, [soundingsTag(a)], a.at, false);
		items.forEach((it, i) => {
			for (const d of placed.before.get(i) ?? []) decision(d);
			for (const b of batches.before.get(i) ?? []) batch(b);
			for (const c of sounded.before.get(i) ?? []) sounding(c);
			for (const a of soundingsAsks.before.get(i) ?? []) ask(a);
			// A session divider is no message: it shows in every thread.
			if (!discussed.hidden.has(it.id) && it.kind !== 'session')
				push(it.id, itemThreads(it), it.at, false, it.kind === 'user');
		});
		for (const d of placed.end) decision(d);
		for (const b of batches.end) batch(b);
		for (const c of sounded.end) sounding(c);
		for (const a of soundingsAsks.end) ask(a);
		return out;
	});
	const topicsOf = $derived(new Map(entries.map((e) => [e.key, e.topics])));
	const threadsOf = $derived(new Map(entries.map((e) => [e.key, e.threads.map(threadKey)])));
	const rows = $derived(threadRows(entries, current));
	// Offered in the header's project switcher while the chat is open.
	$effect(() => {
		chatThreads.rows = rows.map((r) => ({
			topic: r.topic,
			name: threadName(r.topic),
			hue: threadHue(r.topic),
			count: r.count,
			needs: r.needs,
			project: projects.some((p) => p.id === r.topic)
		}));
	});
	$effect(() => () => {
		chatThreads.rows = [];
	});
	/** Whether a thread's message came in after the captain last read its lane, or its task. */
	const isNew = (e: (typeof entries)[number], t: Tag) =>
		!e.mine &&
		!!e.at &&
		Date.parse(e.at) > Math.max(chatSeen.after(t.topic), chatSeen.after(threadKey(t)));
	/** The lanes: pinned projects first, then the rest by name, Unsorted last. */
	const lanes = $derived.by((): Lane[] => {
		// Rebuilt on each run, never kept: a plain Map.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const unread = new Map<string, number>();
		for (const e of entries)
			for (const topic of e.topics)
				if (e.threads.some((t) => t.topic === topic && isNew(e, t)))
					unread.set(topic, (unread.get(topic) ?? 0) + 1);
		const pinned = (topic: string) => {
			const i = pins.ids.indexOf(topic);
			return i < 0 ? Infinity : i;
		};
		return rows
			.map((r) => ({
				topic: r.topic,
				name: threadName(r.topic),
				hue: threadHue(r.topic),
				unread: unread.get(r.topic) ?? 0,
				needs: r.needs
			}))
			.sort(
				(a, b) =>
					Number(a.topic === UNSORTED) - Number(b.topic === UNSORTED) ||
					pinned(a.topic) - pinned(b.topic) ||
					a.name.localeCompare(b.name)
			);
	});
	/** The tasks of the lane being read, newest first, then its messages about no task. */
	const laneTasks = $derived.by((): LaneTask[] => {
		if (!current) return [];
		// Rebuilt on each run, never kept: a plain Map.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const found = new Map<string, LaneTask & { last: number }>();
		entries.forEach((e, i) => {
			for (const t of e.threads) {
				if (t.topic !== current) continue;
				const task = t.task ?? '-';
				const row = found.get(task) ?? { task, name: taskName(task), unread: 0, last: 0 };
				if (isNew(e, t)) row.unread++;
				row.last = i;
				found.set(task, row);
			}
		});
		if (![...found.keys()].some((k) => k !== '-')) return [];
		return [...found.values()]
			.sort((a, b) => Number(a.task === '-') - Number(b.task === '-') || b.last - a.last)
			.map(({ task, name, unread }) => ({ task, name, unread }));
	});
	const allUnread = $derived(entries.filter((e) => e.threads.some((t) => isNew(e, t))).length);
	/** A phone's sheet of lanes, opened from the lane named in the chat's bar. */
	let lanesSheet = $state(false);
	let swipeFrom: number | null = null;
	let swiped = false;
	/** The lane the chat's bar names on a phone, its task, and how many new messages wait in the others. */
	const laneTitle = $derived.by(() => {
		const lane = lanes.find((l) => l.topic === current);
		const elsewhere = lanes.reduce((n, l) => n + (l.topic === current ? 0 : l.unread), 0);
		return {
			name: lane ? lane.name : current ? threadName(current) : 'All threads',
			hue: lane ? lane.hue : null,
			task: currentTask ? taskName(currentTask) : null,
			sub: current ? 'Firstmate · every task' : 'Firstmate · every lane',
			elsewhere
		};
	});
	/** The next (1) or previous (-1) lane, All first, as a swipe across the chat's bar goes. */
	function stepLane(dir: 1 | -1) {
		const order = [null, ...lanes.map((l) => l.topic)];
		const at = Math.max(0, order.indexOf(current));
		const next = order[(at + dir + order.length) % order.length];
		taskFilter = null;
		pickThread(next);
	}
	// Reading a lane (or one of its tasks) reads what is in it so far.
	$effect(() => {
		if (!current) return;
		let latest = 0;
		for (const e of entries)
			if (
				e.at &&
				e.threads.some(
					(t) => t.topic === current && (!currentTask || (t.task ?? '-') === currentTask)
				)
			)
				latest = Math.max(latest, Date.parse(e.at));
		const key = currentTask ? `${current}/${currentTask}` : current;
		if (latest) untrack(() => chatSeen.read(key, latest));
	});
	/** Where a message can be moved: the threads in the chat, then the other projects, then Unsorted. */
	const moveTo = $derived.by(() => {
		const seen = new Set(rows.map((r) => r.topic).filter((t) => t !== UNSORTED));
		const topics = [
			...seen,
			...projects
				.filter((p) => p.registered && !seen.has(p.id))
				.map((p) => p.id)
				.sort((a, b) => threadName(a).localeCompare(threadName(b))),
			UNSORTED
		];
		return topics.map((topic) => ({ topic, name: threadName(topic), hue: threadHue(topic) }));
	});
	// Routine progress, folded a run at a time; a run opened stays open.
	const progress = $derived(
		progressRuns(
			items,
			(id) => !discussed.hidden.has(id) && view(id) === 'show',
			(partId) => forms.has(partId),
			(i) =>
				!!placed.before.get(i)?.length ||
				!!batches.before.get(i)?.length ||
				!!sounded.before.get(i)?.length ||
				!!soundingsAsks.before.get(i)?.length
		)
	);
	let openProgress = $state<Record<string, boolean>>({});
	/**
	 * A call waiting on the captain is a pointer here, to its one full copy On deck,
	 * unless they brought it into the chat (from Decisions, or by talking about it).
	 */
	const pointed = (d: Decision) =>
		!!d.card &&
		!d.answer &&
		escalated(d.card) &&
		!d.card.following &&
		!opened.has(d.head.cardId) &&
		!discussed.byCard.get(d.head.cardId)?.messages.length &&
		!asking.get(d.head.cardId)?.length;
	/** Whether an entry is in the thread (and task) being read. */
	function inThread(key: string): 'show' | 'hide' {
		const topics = topicsOf.get(key);
		if (!current || !topics) return 'show';
		if (currentTask)
			return threadsOf.get(key)?.includes(`${current}/${currentTask}`) ? 'show' : 'hide';
		return topics.includes(current) ? 'show' : 'hide';
	}
	// A stream shows its latest few entries; "Show earlier" adds as many again each time.
	let streamMore = $state(0);
	$effect(() => {
		void taskStream?.task;
		streamMore = 0;
	});
	const streamKeys = $derived(
		taskStream ? entries.filter((e) => inThread(e.key) === 'show').map((e) => e.key) : []
	);
	const streamKept = $derived(
		taskStream && latest > 0 ? new Set(streamKeys.slice(-(latest + streamMore))) : null
	);
	/** How many of the stream's entries are left out above its latest. */
	const streamHidden = $derived(streamKept ? streamKeys.length - streamKept.size : 0);
	/** How an entry shows while a thread is read: in full, or not at all. */
	function view(key: string): 'show' | 'hide' {
		if (inThread(key) === 'hide') return 'hide';
		return streamKept && !streamKept.has(key) ? 'hide' : 'show';
	}
	/** The thread a message ends in, for whether the next one needs its own tag. */
	function lastTopic(it: Item): string | null {
		if (it.kind === 'user') return tagged.users.get(it.id)?.topic ?? null;
		if (it.kind !== 'turn') return null;
		for (let pi = it.parts.length - 1; pi >= 0; pi--) {
			const secs = tagged.parts.get(it.parts[pi].id);
			if (secs?.length) return secs[secs.length - 1].tag.topic;
		}
		return tagged.turns.get(it.id)?.topic ?? null;
	}
	/**
	 * How a Firstmate turn shows its threads: each text part's sections (only
	 * the thread's while one is read, unless dimmed), the tag in its header, and
	 * a tag above any bubble whose thread differs from the one before it.
	 */
	function layoutTurn(
		it: Extract<Item, { kind: 'turn' }>,
		all: boolean,
		grouped: boolean,
		prev: string | null
	) {
		// Rebuilt on each call, never kept: a plain Map.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const parts = new Map<
			string,
			{ secs: TaggedSection[]; whole: boolean; above: TaggedSection | null }
		>();
		let head: TaggedSection | null = null;
		let hidden = 0;
		let first = true;
		for (const p of it.parts) {
			if (p.kind !== 'text') continue;
			const every = tagged.parts.get(p.id) ?? [];
			const inCurrent = (x: TaggedSection) =>
				!x.intro &&
				x.tag.topic === current &&
				(!currentTask || (x.tag.task ?? '-') === currentTask);
			// A reply with a form shows whole: in a thread as one bubble under it, else in its tagged sections without the form.
			const asked = forms.get(p.id);
			const words = asked && parseMarkers(asked.words);
			const own = !words
				? every
				: all
					? every.map((s, i) => ({ ...s, text: words[i]?.text ?? '' }))
					: every.length
						? [every.find(inCurrent) || every[0]]
						: [];
			const filed = all ? own : own.filter(inCurrent);
			// A round-up's intro shows with any of its sections.
			const secs =
				filed.length && own[0]?.intro && !filed.includes(own[0]) ? [own[0], ...filed] : filed;
			hidden += own.length - secs.length - (own[0]?.intro && !secs.length ? 1 : 0);
			let above: TaggedSection | null = null;
			if (secs.length === 1) {
				if (first && !grouped) head = secs[0];
				else if (secs[0].tag.topic !== prev) above = secs[0];
				prev = secs[0].tag.topic;
			} else if (secs.length) prev = null;
			if (secs.length) first = false;
			parts.set(p.id, { secs, whole: secs.length === own.length, above });
		}
		if (first && !grouped)
			head = {
				key: `turn:${it.id}`,
				text: '',
				tag: tagged.turns.get(it.id) ?? UNSORTED_TAG,
				intro: false
			};
		return { parts, head, hidden };
	}

	function decide(partId: string, a: FormAnswer, note: string | null) {
		const asked = forms.get(partId);
		const text = asked ? answerText(asked.form, a, note) : '';
		// Never typed into an open menu, where Enter would choose for the captain.
		if (!text || !via || held) return;
		void firstmateChat.send(text, via, token, working && !waitingOnAnswer);
	}

	/** Dismiss a quick question without answering it, saying so in the chat with the reason. */
	function dismissForm(partId: string, reason: string | null) {
		const asked = forms.get(partId);
		if (!asked || !via || held) return;
		void firstmateChat.send(
			dismissText(asked.form, reason),
			via,
			token,
			working && !waitingOnAnswer
		);
	}

	// The captain's 👍 on Firstmate's messages, kept by the server, read again when the page regains focus.
	$effect(() => {
		const refresh = () => {
			void reactions.refresh();
			void cleared.refresh();
		};
		refresh();
		window.addEventListener('focus', refresh);
		return () => window.removeEventListener('focus', refresh);
	});
	/** Marks a Firstmate message 👍 (telling Firstmate which, once the server has newly kept it), or takes the mark back, which sends nothing. */
	async function thumbsUp(partId: string, words: string) {
		if (reactions.has(partId)) {
			void reactions.set(partId, false, token);
			return;
		}
		const text = reactionText(words);
		const to = via;
		if (!text || !to || held) return;
		if (await reactions.set(partId, true, token))
			void firstmateChat.send(text, to, token, working && !waitingOnAnswer);
	}

	let terminalOpen = $state(false);
	/** Open the terminal drawer with the keyboard in it, ready to answer what waits there. */
	function openTerminal() {
		terminalOpen = true;
		void tick().then(() =>
			terminalPanel?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')?.focus()
		);
	}
	let terminalFull = $state(false);
	let terminalPanel = $state<HTMLDivElement | null>(null);
	/** How the browser's full screen is left: 'hold' when Esc stays Claude Code's, 'press' otherwise. */
	let terminalExit = $state<'hold' | 'press' | null>(null);

	// Maximised, the panel also asks for the browser's real full screen, keeping Esc for
	// Claude Code where the browser allows (holding Esc then leaves). The terminal refits
	// to whatever size results, and the session's tmux window follows it.
	async function setTerminalFull(full: boolean) {
		terminalFull = full;
		if (!full) return leaveFullscreen(terminalPanel);
		if (!terminalPanel) return;
		const r = await enterFullscreen(terminalPanel, { keepEscape: true });
		terminalExit = r.full ? (r.escapeKept ? 'hold' : 'press') : null;
	}

	// Leaving the browser's full screen (Esc, or its own controls) restores the drawer.
	$effect(() => {
		const panel = terminalPanel;
		if (!panel) return;
		const onchange = () => {
			if (document.fullscreenElement === panel) return;
			terminalExit = null;
			terminalFull = false;
		};
		panel.addEventListener('fullscreenchange', onchange);
		return () => {
			panel.removeEventListener('fullscreenchange', onchange);
			leaveFullscreen(panel);
		};
	});
	// The MCP tool calls with an app to draw, asked about once each as their results land.
	let apps = $state<Record<string, ChatAppView>>({});
	// Bookkeeping only, never drawn: a plain Set, so asking does not rerun the effect.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const asked = new Set<string>();
	$effect(() => {
		const fresh = finishedMcpCalls(items).filter((id) => !asked.has(id));
		if (!fresh.length || !token) return;
		for (const id of fresh) asked.add(id);
		chatApps(fresh, token).then(
			(v) => {
				if (Object.keys(v.apps).length) apps = { ...apps, ...v.apps };
			},
			() => {
				// Asked again on the next change, or the next visit.
				for (const id of fresh) asked.delete(id);
			}
		);
	});
	// Apps open expanded; the ones the captain collapsed stay so while the chat is open.
	let collapsedApps = $state<Record<string, boolean>>({});
	let openNotice = $state<Record<string, boolean>>({});
	let starting = $state(false);
	let startError = $state<string | null>(null);

	/** The whole chat: holding Space anywhere over it talks (see spaceToTalk). */
	let chatArea: HTMLElement | null = $state(null);
	let scroller: HTMLDivElement | undefined = $state();
	let atBottom = $state(true);
	// A decision brought into view (Chat about this) holds the place until the captain scrolls back down.
	let holding = false;
	// One on its way into view: shown here, and to be brought into view once the transcript is in.
	const bringing = $derived(!!composerBus.decision && decisionIds.has(composerBus.decision));
	// Drawn, so it can be brought into view: where it was asked, back past the latest messages.
	const bringAt = $derived.by(() => {
		if (!bringing) return -1;
		for (const [i, ds] of placed.before)
			if (ds.some((d) => d.head.cardId === composerBus.decision)) return i;
		for (const [part, d] of linked)
			if (d.head.cardId === composerBus.decision) return itemOf(items, part);
		return -1;
	});
	$effect(() => {
		if (bringAt >= 0 && bringAt < drawnFrom) showFrom(bringAt);
	});
	const nearBottom = () =>
		!scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;

	// Only the latest messages are drawn (lib/chat/window.ts), so a tab left open all day stays
	// light: reaching the top of what is drawn draws more, and back at the latest the window
	// closes up again.
	/** The first message drawn while the captain reads back; null for the latest ones. */
	let shownFrom = $state<string | null>(null);
	// A cleared view (the Clear button, or /clear typed in the box) draws only what came after
	// the clear, on every device; "Show earlier messages" brings the rest back on this page.
	/** The clear the captain chose to see past here, so a newer clear hides again. */
	let seenPast = $state<string | null>(null);
	const hiddenBefore = $derived(
		cleared.at && seenPast !== cleared.at ? clearedStart(items, cleared.at) : 0
	);
	// A stream draws everything the page holds: its latest few may be well back in the chat.
	const drawnFrom = $derived(
		taskStream ? 0 : Math.max(windowStart(items, shownFrom), hiddenBefore)
	);
	const drawn = $derived(drawnFrom ? items.slice(drawnFrom) : items);
	/** Whether the top of what is drawn is where the captain cleared the chat. */
	const atClear = $derived(hiddenBefore > 0 && drawnFrom === hiddenBefore);
	/** Draws from items[i] on. */
	const showFrom = (i: number) => {
		if (i < hiddenBefore) seenPast = cleared.at;
		shownFrom = items[Math.max(0, i)]?.id ?? null;
	};
	/** Clears the chat's view: hides what is on screen, keeping all of it. */
	function clearView() {
		seenPast = null;
		shownFrom = null;
		void cleared.set(true, token);
	}
	/** Draws more of what the page holds, else reads back through the archive and draws what came. */
	async function earlier() {
		if (atClear) return showFrom(hiddenBefore - WINDOW_STEP);
		if (drawnFrom > 0) return showFrom(drawnFrom - WINDOW_STEP);
		if (await firstmateChat.loadOlder()) showFrom(0);
	}

	// Follow new messages (and a composer grown by attached files) while the captain is at the
	// bottom; jump to the end on a new transcript. Not while a decision is on its way into view
	// (Chat about this) or held there: following would scroll it straight back out.
	let stick = true;
	$effect.pre(() => {
		void items.length;
		void lastItem;
		void picker;
		void menu;
		void signIn;
		void inTerminal;
		void firstmateChat.pending.length;
		void attachments.drafts.length;
		void placed.end.length;
		void sounded.end.length;
		void soundingsAsks.end.length;
		void discussed.hidden.size;
		stick = nearBottom() && !holding && !bringing;
	});
	$effect(() => {
		void items;
		void picker;
		void menu;
		void signIn;
		void inTerminal;
		void firstmateChat.pending.length;
		void attachments.drafts.length;
		void placed;
		void sounded;
		void soundingsAsks;
		void discussed;
		void firstmateChat.resets;
		// Checked again once drawn: a decision may have been brought into view meanwhile.
		if (stick)
			void tick().then(() => {
				if (!holding && !bringing) scroller?.scrollTo({ top: scroller.scrollHeight });
			});
	});
	// What lands grows after it is drawn (an expanded app sizes its frame to the app): keep
	// following the latest while the captain is at the bottom.
	let stream = $state<HTMLDivElement | null>(null);
	$effect(() => {
		const el = scroller;
		if (!stream || !el) return;
		const watch = new ResizeObserver(() => {
			if (atBottom && !holding) el.scrollTo({ top: el.scrollHeight });
		});
		watch.observe(stream);
		return () => watch.disconnect();
	});

	/** Five minutes or less after a message from the same sender: shown under it, without a header. */
	const GROUP_MS = 5 * 60_000;
	/** The message drawn before items[i]: not in a decision's thread, nor left out of the thread read. */
	function previousShown(i: number): number {
		let j = i - 1;
		while (j >= 0 && (discussed.hidden.has(items[j].id) || view(items[j].id) === 'hide')) j--;
		return j;
	}
	function groupedWithPrevious(i: number): boolean {
		// Messages in a decision's thread are not in the conversation, and a decision card breaks a run.
		const j = previousShown(i);
		// The first message drawn shows who sent it.
		if (j >= 0 && j < drawnFrom) return false;
		const v = view(items[i].id);
		if (j >= 0 && view(items[j].id) !== v) return false;
		for (let k = j + 1; k <= i; k++)
			if (
				(placed.before.get(k) ?? []).some((d) => view(`d:${d.id}`) !== 'hide') ||
				(batches.before.get(k) ?? []).some((b) => view(`b:${b.id}`) !== 'hide') ||
				(sounded.before.get(k) ?? []).some((c) => view(`s:${c.id}`) !== 'hide') ||
				(soundingsAsks.before.get(k) ?? []).some((a) => view(`s:${a.id}`) !== 'hide')
			)
				return false;
		const a = items[j];
		const b = items[i];
		if (!a || !b || a.kind !== b.kind || (b.kind !== 'user' && b.kind !== 'turn')) return false;
		return Date.parse(b.at) - Date.parse(a.at) <= GROUP_MS;
	}

	/** A message's time, with its day when it was not today (the chat's history runs back days). */
	const time = (at: string) => {
		const d = new Date(at);
		const clock = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		return d.toDateString() === new Date(now).toDateString()
			? clock
			: `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${clock}`;
	};
	/** A session divider's day and time. */
	const when = (at: string) =>
		new Date(at).toLocaleString([], {
			weekday: 'short',
			day: 'numeric',
			month: 'short',
			hour: '2-digit',
			minute: '2-digit'
		});

	// Reading back through the chat archive: once this page has the session as it stands,
	// whenever the top of the chat comes near, keeping the captain's place as earlier records land.
	let searching = $state(false);
	let searchQuery = $state('');
	let sentinel = $state<HTMLDivElement | null>(null);
	let topNear = $state(false);
	const NEAR_TOP = 600;
	const nearTop = () =>
		!!sentinel &&
		!!scroller &&
		sentinel.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top - NEAR_TOP;
	$effect(() => {
		const root = scroller;
		if (!sentinel || !root) return;
		const io = new IntersectionObserver(([e]) => (topNear = e.isIntersecting), {
			root,
			rootMargin: `${NEAR_TOP}px 0px 0px 0px`
		});
		io.observe(sentinel);
		return () => io.disconnect();
	});
	/** How many pages a stream reads back by itself looking for its latest few. */
	const STREAM_PAGES = 4;
	/** Records are being added above: one page at a time, each settled before the next. */
	let placing = $state(false);
	$effect(() => {
		const state = firstmateChat.older;
		// A stream reads back only when asked: its latest few rarely fill the screen.
		if (taskStream || !topNear || placing || !firstmateChat.synced) return;
		if (drawnFrom === 0 && state !== 'unknown' && state !== 'more') return;
		// A cleared chat reads back only when asked.
		if (atClear) return;
		// The observer may not have seen what was drawn since: ask the page itself.
		void tick().then(() => {
			if (placing) return;
			if (nearTop()) void keepPlace(earlier);
			else topNear = false;
		});
	});
	// A stream short of its latest few reads back through the archive for them, a few pages at most.
	let streamPages = $state(0);
	$effect(() => {
		void taskStream?.task;
		streamPages = 0;
	});
	$effect(() => {
		const state = firstmateChat.older;
		if (!taskStream || placing || !firstmateChat.synced) return;
		if (streamKeys.length >= Math.max(latest, 1) || streamPages >= STREAM_PAGES) return;
		if (state !== 'unknown' && state !== 'more') return;
		untrack(() => {
			streamPages++;
			void keepPlace(earlier);
		});
	});
	/** Runs `load`, which adds records above, and keeps what the captain was reading where it was. */
	async function keepPlace(load: () => Promise<unknown>) {
		if (placing) return;
		placing = true;
		const el = scroller;
		const follow = nearBottom();
		// The first message in view, and where it is.
		const top = el?.getBoundingClientRect().top ?? 0;
		const first = el
			? [...el.querySelectorAll<HTMLElement>('[data-bubble]')].find(
					(b) => b.getBoundingClientRect().bottom > top
				)
			: undefined;
		const key = first?.dataset.bubble;
		const was = first?.getBoundingClientRect().top ?? 0;
		await load();
		await tick();
		const settle = () => {
			if (!el || follow || !key) return;
			const now = el.querySelector<HTMLElement>(`[data-bubble="${CSS.escape(key)}"]`);
			if (now) el.scrollTop += now.getBoundingClientRect().top - was;
		};
		settle();
		// What was drawn can still grow for a frame (code blocks, cards): settle again after it.
		await new Promise((done) => requestAnimationFrame(done));
		settle();
		topNear = nearTop();
		placing = false;
	}
	/** Shows a message the search found: in every thread, reading back as far as it is. */
	async function reveal(hit: ChatSearchHit) {
		// Out of the way, keeping what was typed for the next result.
		searching = false;
		pickThread(null);
		if (!firstmateChat.has(hit.uuid)) await keepPlace(() => firstmateChat.loadOlder(hit.uuid));
		holding = true;
		await tick();
		await jumpTo(hit.bubble);
	}

	const status = $derived.by(() => {
		if (firstmateChat.connection === 'lost') return { dot: 'bg-danger', label: 'Reconnecting' };
		if (!session) return { dot: 'bg-muted-foreground', label: 'Connecting' };
		if (session.state === 'external') return { dot: 'bg-muted-foreground', label: 'Read-only' };
		if (session.state === 'starting') return { dot: 'animate-pulse bg-sea', label: 'Starting' };
		if (session.state !== 'ours') return { dot: 'bg-muted-foreground', label: 'Not running' };
		if (!session.canSend) return { dot: 'bg-warning', label: 'Restart needed' };
		if (picker) return { dot: 'bg-sea', label: 'Asking you' };
		if (signIn) return { dot: 'bg-warning', label: 'Waiting on you to sign in' };
		if (inTerminal) return { dot: 'bg-warning', label: 'Waiting on you in terminal' };
		if (menu) return { dot: 'bg-sea', label: 'Menu open' };
		return working
			? { dot: 'animate-pulse bg-working', label: 'Working' }
			: { dot: 'bg-success', label: 'Waiting for you' };
	});

	async function start() {
		starting = true;
		startError = null;
		const r = await act('/api/firstmate/start', token);
		starting = false;
		if (!r.ok) startError = r.error;
	}

	/** The message the captain is replying to, quoted above the composer. */
	let replyTo = $state<ReplyTo | null>(null);
	/** That message's thread, which the reply is sent in. */
	let replyTag = $state<Tag | null>(null);
	/** A captain's message as its bubble shows it: no quote of its own, no attached-file lines. */
	const captainWords = (text: string) =>
		parseAttachments(parseThread(parseReply(text).body).text).text;
	function startReply(who: ReplyTo['who'], text: string, key: string) {
		if (!via) return;
		const snippet = snippetOf(who === 'captain' ? captainWords(text) : text);
		if (!snippet) return;
		replyTo = { who, snippet };
		replyTag = tagged.users.get(key) ?? tagged.parts.get(key)?.find((s) => !s.intro)?.tag ?? null;
	}
	/** How long the last message's thread carries on to the next one sent without a thread (lanes). */
	const CARRY_MS = 15 * 60_000;
	/**
	 * Where the next message goes, as the box says: the thread of the message
	 * being replied to, else the thread (and, with lanes, the task) being read;
	 * with lanes, else the thread of the last message while it is fresh.
	 */
	const sendTarget = $derived.by(() => {
		const option = (t: Pick<Tag, 'topic' | 'task'>, why: string | null) => ({
			topic: t.topic,
			name: threadName(t.topic),
			hue: threadHue(t.topic),
			task: t.task && t.task !== '-' ? t.task : null,
			taskName: t.task && t.task !== '-' ? taskName(t.task) : null,
			why
		});
		if (replyTo && replyTag && replyTag.topic !== UNSORTED)
			return option(replyTag, 'from the message you’re replying to');
		if (current && current !== UNSORTED)
			return option({ topic: current, task: currentTask ?? undefined }, 'the lane you’re reading');
		for (let i = entries.length - 1; i >= 0; i--) {
			const e = entries[i];
			const t = e.threads.findLast((x) => x.topic !== UNSORTED);
			if (!t) continue;
			if (!e.at || now - Date.parse(e.at) > CARRY_MS) return null;
			return option(t, `carries on from the ${time(e.at)} message`);
		}
		return null;
	});

	/** The bubble a reply quotes, looked for in the messages before it (by `before`, an index into items). */
	function original(to: ReplyTo, before = items.length): string | null {
		for (let i = Math.min(before, items.length) - 1; i >= 0; i--) {
			const it = items[i];
			if (to.who === 'captain' && it.kind === 'user' && quotes(to, captainWords(it.text)))
				return it.id;
			if (to.who === 'firstmate' && it.kind === 'turn')
				for (let pi = it.parts.length - 1; pi >= 0; pi--) {
					const part = it.parts[pi];
					if (part.kind === 'text' && quotes(to, replyWords(part))) return part.id;
				}
		}
		return null;
	}

	/** Scroll to the quoted message and light it up briefly, drawing back to it if it is not drawn. */
	async function jumpTo(key: string | null) {
		if (!key) return;
		const find = () =>
			scroller?.querySelector<HTMLElement>(`[data-bubble="${CSS.escape(key)}"]`) ?? null;
		let el = find();
		if (!el) {
			const i = itemOf(items, key);
			if (i < 0 || i >= drawnFrom) return;
			showFrom(i);
			await tick();
			el = find();
		}
		if (!el) return;
		el.scrollIntoView({ block: 'center', behavior: 'smooth' });
		el.classList.remove('reply-flash');
		// Restarts the light when the same quote is followed again.
		requestAnimationFrame(() => el.classList.add('reply-flash'));
		setTimeout(() => el.classList.remove('reply-flash'), 1800);
	}

	/**
	 * Touch: swipe a bubble to the right to reply (as in WhatsApp), or hold it to
	 * show its Reply button. The bubble follows the finger; vertical scrolling wins,
	 * and so does sideways scrolling inside a wide code block or table. `reply` is
	 * null when the bubble can't be replied to.
	 */
	let revealed = $state<string | null>(null);

	/**
	 * While live review is on, a link in a reply to a task's preview opens it
	 * for review (PreviewWindow), in a tab of its own with the review's panel,
	 * instead of as the bare page; a modified click is left alone.
	 */
	let reviewing = $state<{ task: TaskSummary; from: Box } | null>(null);
	function previewLinks(node: HTMLElement) {
		const click = (e: MouseEvent) => {
			if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
			if (!liveReviewOn() || !(e.target instanceof Element)) return;
			const a = e.target.closest('a[href]');
			const task = a && previewOf((a as HTMLAnchorElement).href, tasks);
			if (!a || !task) return;
			e.preventDefault();
			reviewing = { task, from: a.getBoundingClientRect() };
		};
		node.addEventListener('click', click);
		return { destroy: () => node.removeEventListener('click', click) };
	}

	function swipeToReply(node: HTMLElement, reply: (() => void) | null) {
		let x0 = 0;
		let y0 = 0;
		let dx = 0;
		let mode: 'idle' | 'maybe' | 'swipe' | 'scroll' = 'idle';
		let hold: ReturnType<typeof setTimeout> | undefined;
		const set = (v: number) => {
			node.style.transform = v ? `translateX(${v}px)` : '';
			node.style.setProperty('--swipe', String(Math.min(v / 56, 1)));
		};
		const scrollsSideways = (target: EventTarget | null) => {
			for (
				let el = target instanceof Element ? target : null;
				el && el !== node;
				el = el.parentElement
			) {
				const { overflowX } = getComputedStyle(el);
				if ((overflowX === 'auto' || overflowX === 'scroll') && el.scrollWidth > el.clientWidth)
					return true;
			}
			return false;
		};
		const start = (e: TouchEvent) => {
			if (revealed && revealed !== node.dataset.bubble) revealed = null;
			if (!reply || e.touches.length !== 1 || scrollsSideways(e.target)) return;
			x0 = e.touches[0].clientX;
			y0 = e.touches[0].clientY;
			dx = 0;
			mode = 'maybe';
			node.style.transition = 'none';
			hold = setTimeout(() => {
				if (mode === 'maybe') revealed = node.dataset.bubble ?? null;
			}, 450);
		};
		const move = (e: TouchEvent) => {
			if (mode === 'idle' || mode === 'scroll') return;
			const x = e.touches[0].clientX - x0;
			const y = e.touches[0].clientY - y0;
			if (mode === 'maybe') {
				if (Math.abs(y) > 10) mode = 'scroll';
				else if (x > 12) mode = 'swipe';
				if (mode !== 'maybe') clearTimeout(hold);
			}
			if (mode !== 'swipe') return;
			dx = Math.max(0, Math.min(x, 80));
			set(dx);
		};
		const end = () => {
			clearTimeout(hold);
			if (mode === 'swipe' && dx >= 56) {
				navigator.vibrate?.(10);
				reply?.();
			}
			mode = 'idle';
			node.style.transition = 'transform 180ms ease-out';
			set(0);
		};
		node.addEventListener('touchstart', start, { passive: true });
		node.addEventListener('touchmove', move, { passive: true });
		node.addEventListener('touchend', end);
		node.addEventListener('touchcancel', end);
		return {
			update(next: (() => void) | null) {
				reply = next;
			},
			destroy() {
				clearTimeout(hold);
				node.removeEventListener('touchstart', start);
				node.removeEventListener('touchmove', move);
				node.removeEventListener('touchend', end);
				node.removeEventListener('touchcancel', end);
			}
		};
	}

	// Files dragged over the chat: a count, since entering a child fires dragenter again.
	let dragging = $state(0);
	const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');

	const isLive = (item: Item, pi: number) =>
		working && item === lastItem && item.kind === 'turn' && pi === item.parts.length - 1;
</script>

{#snippet replyButton(key: string, who: ReplyTo['who'], text: string)}
	<button
		class="reply-btn {revealed === key ? 'is-revealed' : ''}"
		aria-label={who === 'firstmate'
			? 'Reply to this message from Firstmate'
			: 'Reply to your message'}
		title="Reply"
		onclick={() => {
			revealed = null;
			startReply(who, text, key);
		}}><Reply class="size-4" aria-hidden="true" /></button
	>
{/snippet}

{#snippet thumbsButton(key: string, words: string)}
	{@const on = reactions.has(key)}
	<button
		class="reply-btn thumbs-btn {revealed === key ? 'is-revealed' : ''} {on ? 'is-on' : ''}"
		aria-label={on ? 'Take back your thumbs-up' : 'Thumbs up this message from Firstmate'}
		aria-pressed={on}
		title={on ? 'Take back 👍' : '👍'}
		disabled={!on && !!held}
		onclick={() => {
			revealed = null;
			void thumbsUp(key, words);
		}}><ThumbsUp class="size-4" aria-hidden="true" /></button
	>
{/snippet}

{#snippet quote(to: ReplyTo, target: string | null)}
	<button
		class="reply-quote reply-quote-{to.who}"
		disabled={!target}
		title={target ? 'Show the message this replies to' : 'That message is no longer in the chat'}
		onclick={() => void jumpTo(target)}
	>
		<span class="reply-quote-who">{to.who === 'firstmate' ? 'Firstmate' : 'You'}</span>
		<span class="reply-quote-text">{to.snippet}</span>
	</button>
{/snippet}

{#snippet decisionCard(d: Decision, asked: DecisionFormT | null)}
	<ChatDecisionCard
		decision={d}
		project={projectName(d.head.projectId)}
		{now}
		{asked}
		thread={threadOwner.get(d.head.cardId) === d.id
			? (discussed.byCard.get(d.head.cardId) ?? null)
			: null}
		pending={threadOwner.get(d.head.cardId) === d.id ? (asking.get(d.head.cardId) ?? []) : []}
		focus={firstmateChat.synced &&
			composerBus.decision === d.head.cardId &&
			threadOwner.get(d.head.cardId) === d.id}
		onFocused={() => {
			// Opened here, it keeps its card in the conversation.
			openedDecisions.add(d.head.cardId);
			composerBus.decision = null;
			holding = true;
		}}
		onRetry={(id) => firstmateChat.retry(id, token, working && !waitingOnAnswer)}
		onDismiss={(id) => firstmateChat.dismiss(id)}
	/>
{/snippet}

{#snippet decisionRow(d: Decision)}
	<div class="msg msg-firstmate msg-grouped">
		<span class="msg-gutter" aria-hidden="true"></span>
		<div class="min-w-0 flex-1">
			<div class="msg-tagline">{@render tagOf(decisionTag(d), `decision:${d.head.cardId}`)}</div>
			{#if pointed(d)}
				{@render pointer(d.head.cardId, d.head.question)}
			{:else}
				{@render decisionCard(d, null)}
			{/if}
		</div>
	</div>
{/snippet}

<!-- A call waiting on the captain: its one full copy is On deck's; this points there. -->
{#snippet pointer(id: string, question: string)}
	<p
		class="flex max-w-[min(100%,40rem)] items-start gap-2 text-sm text-muted-foreground"
		data-call-pointer={id}
	>
		<Hand class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
		<span class="min-w-0">Asked you: <span class="text-foreground">{question}</span></span>
		<button
			type="button"
			class="-my-1 ml-auto inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-1 font-medium text-gold hover:bg-muted max-md:min-h-11"
			title="Show it in On deck, where you answer it"
			onclick={() => calls.bringForward(id)}
			data-with-you>With you<ChevronRight class="size-3.5" aria-hidden="true" /></button
		>
	</p>
{/snippet}

{#snippet progressLine(run: ProgressRun)}
	<button
		class="thread-fold"
		aria-expanded={!!openProgress[run.first]}
		data-progress-fold={run.first}
		onclick={() => (openProgress = { ...openProgress, [run.first]: !openProgress[run.first] })}
	>
		<ChevronRight
			class="size-3.5 shrink-0 transition-transform {openProgress[run.first] ? 'rotate-90' : ''}"
			aria-hidden="true"
		/>
		<span class="min-w-0 truncate"
			>{run.ids.length}
			{run.ids.length === 1 ? 'update' : 'updates'}{run.latest
				? ` · latest: ${run.latest}`
				: ''}</span
		>
		<span class="tabular ml-auto shrink-0">{time(run.at)}</span>
	</button>
{/snippet}

{#snippet decisionEntry(d: Decision)}
	{@const key = `d:${d.id}`}
	{@const v = view(key)}
	{#if v === 'show'}{@render decisionRow(d)}{/if}
{/snippet}

{#snippet batchEntry(b: ChatBatch)}
	{@const key = `b:${b.id}`}
	{@const v = view(key)}
	{#if v === 'show'}
		{@const task = tasks.find((t) => t.id === b.batch.taskId)}
		<div class="flex flex-col gap-1">
			<div class="msg-tagline">{@render tagOf(batchTag(b), `batch:${b.id}`)}</div>
			<FeedbackBatch
				batch={b}
				project={projectName(task?.projectId ?? null)}
				runs={task?.runs ?? null}
			/>
		</div>
	{/if}
{/snippet}

{#snippet soundingsEntry(c: SoundingsCard)}
	{#if view(`s:${c.id}`) === 'show'}
		<div class="flex flex-col gap-1">
			<div class="msg-tagline">{@render tagOf(soundingsTag(c), `soundings:${c.id}`)}</div>
			<SoundingsChatCard card={c} message={sentById.get(askId(c)) ?? null} {token} now={live.now} />
		</div>
	{/if}
{/snippet}

{#snippet askEntry(a: SoundingsAsk)}
	{#if view(`s:${a.id}`) === 'show'}
		<div class="flex flex-col gap-1">
			<div class="msg-tagline">{@render tagOf(soundingsTag(a), `soundings:${a.id}`)}</div>
			<SoundingsAskCard ask={a} now={live.now} />
		</div>
	{/if}
{/snippet}

{#snippet tagOf(tag: Tag, key: string)}
	<ThreadTag
		{tag}
		threads={moveTo}
		{taskName}
		onMove={(topic) => chatTags.move(key, topic)}
		onShow={showThread}
	/>
{/snippet}

{#snippet captainText(text: string, linked: boolean)}
	{#each parseRefs(text) as piece, pi (pi)}{#if typeof piece === 'string'}{piece}{:else if linked}<a
				href="/tasks/{encodeURIComponent(piece.id)}"
				class="mx-px inline-block rounded-md bg-sea/15 px-1.5 text-[0.875em] font-medium whitespace-nowrap text-sea no-underline hover:bg-sea/25"
				title={piece.url ?? piece.title}>{chipLabel(piece)}</a
			>{:else}<span
				class="mx-px inline-block rounded-md bg-sea/15 px-1.5 text-[0.875em] font-medium whitespace-nowrap text-sea"
				>{chipLabel(piece)}</span
			>{/if}{/each}
{/snippet}

<!-- The conversation sits on the graph-paper grid, behind its speech bubbles. -->
<section
	bind:this={chatArea}
	class="chat-grid relative flex min-h-0 min-w-0 flex-1 flex-col bg-panel"
	aria-label="Firstmate"
	ondragenter={(e) => {
		if (!hasFiles(e) || !via) return;
		e.preventDefault();
		dragging++;
	}}
	ondragover={(e) => {
		if (hasFiles(e) && via) e.preventDefault();
	}}
	ondragleave={(e) => {
		if (hasFiles(e) && via) dragging = Math.max(0, dragging - 1);
	}}
	ondrop={(e) => {
		if (!hasFiles(e) || !via) return;
		e.preventDefault();
		dragging = 0;
		attachments.dropped = [...(e.dataTransfer?.files ?? [])];
	}}
>
	{#if dragging}
		<div
			class="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-sea/60 bg-panel/80"
		>
			<div
				class="flex flex-col items-center gap-2 rounded-xl border border-hair bg-card px-8 py-6 text-center shadow-sm"
			>
				<Upload class="size-6 text-sea" aria-hidden="true" />
				<p class="font-display text-lg font-medium">Drop to attach</p>
				<p class="text-sm text-muted-foreground">
					Kept on this machine for Firstmate to open · up to {UPLOAD_MAX_BYTES / (1024 * 1024)} MB each
				</p>
			</div>
		</div>
	{/if}
	<!-- Session bar: who you are talking to, and whether Firstmate is working. On a phone it is the
	     only bar at the top, so it starts with the menu button. -->
	<div class="border-b">
		<div
			class="flex h-14 items-center gap-3 px-4 text-sm max-md:gap-2 max-md:px-3 sm:px-6 lg:px-10"
		>
			<!-- Embedded under a page's own header (At sea), the page has the menu and the bell. -->
			{#if !head}
				<MenuButton />
				<NotificationsBell />
			{/if}
			<!-- A phone's one bar: the lane being read, which opens the lanes; a swipe goes to the next. -->
			{#if !taskStream}
				<button
					type="button"
					class="lane-title md:hidden"
					aria-haspopup="dialog"
					aria-label="Lane: {laneTitle.name}{laneTitle.task
						? ` › ${laneTitle.task}`
						: ''}. Choose a lane"
					onclick={() => {
						if (swiped) swiped = false;
						else lanesSheet = true;
					}}
					onpointerdown={(e) => (swipeFrom = e.clientX)}
					onpointerup={(e) => {
						if (swipeFrom === null) return;
						const dx = e.clientX - swipeFrom;
						swipeFrom = null;
						if (Math.abs(dx) > 48) {
							swiped = true;
							stepLane(dx < 0 ? 1 : -1);
						}
					}}
					onpointercancel={() => (swipeFrom = null)}
					><span class="thread-dot" data-hue={laneTitle.hue ?? undefined} aria-hidden="true"
					></span><span class="flex min-w-0 flex-col items-start leading-tight"
						><span class="max-w-full truncate text-[1.05rem] font-bold">{laneTitle.name}</span><span
							class="max-w-full truncate text-xs font-normal text-muted-foreground"
							>{laneTitle.task ?? laneTitle.sub}</span
						></span
					>{#if laneTitle.elsewhere}<span
							class="lane-count"
							aria-label="{laneTitle.elsewhere} new in other lanes">{laneTitle.elsewhere}</span
						>{/if}<ChevronDown
						class="size-4 shrink-0 text-muted-foreground"
						aria-hidden="true"
					/></button
				>
			{/if}
			<span class="min-w-0 truncate text-[1.08rem] font-bold {taskStream ? '' : 'max-md:hidden'}"
				>Firstmate</span
			>
			{#if chat.title && !head}<span
					class="hidden truncate text-[1.02rem] text-foreground/80 sm:inline">{chat.title}</span
				>{/if}
			<span class="ml-auto" aria-hidden="true"></span>
			<span
				class="hidden h-8.5 shrink-0 items-center gap-2 rounded-full md:flex {status.label ===
				'Working'
					? 'border border-working/55 bg-working/10 px-3.5 font-medium text-foreground'
					: 'text-muted-foreground'}"
			>
				<span class="size-2 rounded-full {status.dot}" aria-hidden="true"></span>{status.label}
			</span>
			<button
				class="flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border px-3 text-sm font-semibold transition-colors max-md:h-11 {liveCall.on
					? 'border-sea/60 bg-sea/10 text-sea'
					: 'text-muted-foreground hover:bg-muted hover:text-foreground'}"
				aria-pressed={liveCall.on}
				aria-label={liveCall.on ? 'Back to Live mode' : 'Start Live mode'}
				data-live-toggle
				title="Live mode: talk things through with a discussion crew member while Firstmate keeps the watch"
				onclick={() => (liveCall.on ? liveCall.stepIn() : void liveCall.start(token))}
			>
				<AudioLines class="size-4" aria-hidden="true" /><span class="max-md:sr-only">Live</span>
			</button>
			<button
				class="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border text-muted-foreground transition-colors hover:bg-muted max-md:size-11"
				aria-label="Clear the chat"
				title="Clear the chat: hide what is on screen (Show earlier messages brings it back; Firstmate keeps its conversation)"
				data-chat-clear
				onclick={clearView}
			>
				<Eraser class="size-4" />
			</button>
			<button
				class="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors hover:bg-muted max-md:size-11 {searching
					? 'text-foreground'
					: 'text-muted-foreground'}"
				aria-label={searching ? 'Close search' : 'Search the chat history'}
				aria-pressed={searching}
				title="Search every conversation with Firstmate"
				onclick={() => (searching = !searching)}
			>
				<Search class="size-4" />
			</button>
			{#if session?.state === 'ours'}
				<button
					class="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition-colors hover:bg-muted max-md:size-11 {terminalOpen
						? 'text-foreground'
						: 'text-muted-foreground'}"
					aria-label={terminalOpen ? 'Hide Firstmate’s terminal' : 'Show Firstmate’s terminal'}
					aria-pressed={terminalOpen}
					title="Firstmate’s own terminal, for anything the chat cannot show"
					onclick={() => (terminalOpen = !terminalOpen)}
				>
					<SquareTerminal class="size-4" />
				</button>
			{/if}
			{#if onSwapRail && railOpen}
				<button
					class="hidden size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:flex"
					aria-label={railSide === 'left'
						? 'Move On deck to the right'
						: 'Move On deck to the left'}
					title={railSide === 'left' ? 'Move On deck to the right' : 'Move On deck to the left'}
					onclick={onSwapRail}
				>
					<ArrowLeftRight class="size-4" />
				</button>
			{/if}
			<!-- Phones have On deck as its own page instead, in the menu. -->
			{#if onToggleRail}
				<button
					class="relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:hidden"
					aria-label={railOpen ? 'Hide tasks and decisions' : 'Show tasks and decisions'}
					aria-pressed={railOpen}
					onclick={onToggleRail}
				>
					{#if railSide === 'left'}<PanelLeft class="size-4" />{:else}<PanelRight
							class="size-4"
						/>{/if}
					{#if waiting && !railOpen}<span
							class="absolute top-1.5 right-1.5 size-2 rounded-full bg-sea"
							aria-label="{waiting} waiting on you"
						></span>{/if}
				</button>
			{/if}
		</div>
	</div>

	{#if searching}
		<ChatSearch
			bind:query={searchQuery}
			onReveal={(hit) => void reveal(hit)}
			onClose={() => (searching = false)}
		/>
	{/if}

	{#if head}{@render head()}{/if}

	{#if !taskStream}
		<Lanes
			bind:sheet={lanesSheet}
			{lanes}
			{current}
			onPick={(topic) => {
				taskFilter = null;
				pickThread(topic);
			}}
			tasks={laneTasks}
			{currentTask}
			onPickTask={(task) => (taskFilter = task && current ? { topic: current, task } : null)}
			{allUnread}
		/>
	{/if}

	<div class="relative min-h-0 flex-1">
		<div
			bind:this={scroller}
			onscroll={() => {
				atBottom = nearBottom();
				if (!atBottom) {
					// Reading back: what is drawn stays put while messages land below.
					if (shownFrom === null && drawnFrom > 0) shownFrom = items[drawnFrom].id;
					return;
				}
				holding = false;
				if (placing) return;
				firstmateChat.trim();
				shownFrom = null;
			}}
			class="no-scrollbar h-full overflow-y-auto"
		>
			<div
				bind:this={stream}
				class="flex flex-col gap-4 px-4 pt-4 pb-8 sm:px-6 md:gap-6 md:pt-8 md:pb-10 lg:px-10"
			>
				<div
					bind:this={sentinel}
					data-chat-history={firstmateChat.older}
					data-drawn-from={drawnFrom}
				>
					{#if streamHidden > 0}
						<button
							class="history-edge cursor-pointer hover:text-foreground"
							data-stream-earlier={streamHidden}
							onclick={() => (streamMore += Math.max(latest, 1))}
							>Show {Math.min(streamHidden, Math.max(latest, 1))} earlier in this stream{streamHidden >
							Math.max(latest, 1)
								? ` · ${streamHidden} in all`
								: ''}</button
						>
					{:else if atClear}
						<p class="history-edge" data-chat-cleared>
							Chat cleared · {hiddenBefore}
							{hiddenBefore === 1 ? 'message' : 'messages'} hidden ·
							<button
								class="cursor-pointer underline underline-offset-2 hover:text-foreground"
								onclick={() => void keepPlace(earlier)}>Show earlier messages</button
							>
						</p>
					{:else if drawnFrom > 0}
						<button
							class="history-edge cursor-pointer hover:text-foreground"
							onclick={() => void keepPlace(earlier)}>Show earlier messages</button
						>
					{:else if firstmateChat.older === 'loading'}
						<p class="history-edge" role="status">
							<LoaderCircle class="size-3.5 animate-spin" aria-hidden="true" />Reading earlier
							messages…
						</p>
					{:else if firstmateChat.older === 'failed'}
						<p class="history-edge" role="alert">
							Earlier messages could not be read.
							<button
								class="cursor-pointer underline underline-offset-2 hover:text-foreground"
								onclick={() => void keepPlace(earlier)}>Try again</button
							>
						</p>
					{:else if firstmateChat.older === 'more'}
						<button
							class="history-edge cursor-pointer hover:text-foreground"
							onclick={() => void keepPlace(earlier)}>Show earlier messages</button
						>
					{:else if firstmateChat.older === 'none' && items.length}
						<p class="history-edge">The chat history begins here.</p>
					{:else if firstmateChat.older === 'unavailable' && firstmateChat.source?.truncated}
						<p class="history-edge">
							Earlier messages are not shown here; the full conversation is in Firstmate’s terminal.
						</p>
					{/if}
				</div>

				{#if session?.state === 'ours' && !session.canSend}
					<div
						class="my-8 flex max-w-lg flex-col items-start gap-3 rounded-lg border border-warning/40 bg-warning/5 p-4"
						role="alert"
						data-session-recovery
					>
						<p class="font-medium">Restart needed to connect chat</p>
						<p class="text-sm text-muted-foreground">{session.reason}</p>
						<button
							class="cursor-pointer rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background"
							onclick={() => (terminalOpen = true)}>Open Firstmate’s terminal</button
						>
						<p class="text-sm text-muted-foreground">
							Exit the coding tool from its prompt. Closing Wheelhouse alone leaves it running. Then
							choose “Start Firstmate here” to launch it with chat connected.
						</p>
					</div>
				{:else if session && session.state !== 'ours' && session.state !== 'external'}
					<div class="my-8 flex max-w-md flex-col items-start gap-3">
						<p class="font-medium">
							{session.state === 'starting' ? 'Starting Firstmate…' : 'Firstmate is not running'}
						</p>
						{#if session.reason && session.state !== 'starting'}
							<p class="text-sm text-muted-foreground">{session.reason}</p>
						{/if}
						{#if session.state === 'none'}
							<button
								class="flex cursor-pointer items-center gap-2 rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background disabled:opacity-50"
								disabled={starting}
								onclick={start}
							>
								{#if starting}<LoaderCircle
										class="size-4 animate-spin"
										aria-hidden="true"
									/>{/if}Start Firstmate here
							</button>
							<p class="text-xs text-muted-foreground">
								It runs in Firstmate’s checkout{session.skipPermissions
									? ' with --dangerously-skip-permissions'
									: ''}, inside a tmux session that keeps going when you close Wheelhouse.
							</p>
							{#if startError}<p class="text-sm text-danger" role="alert">{startError}</p>{/if}
						{/if}
					</div>
				{:else if taskStream && items.length && !streamKeys.length}
					<p class="py-12 text-sm text-muted-foreground" data-stream-empty>
						Nothing about this task in the chat yet. Ask Firstmate about it below: what you send
						from here is sent in its thread.
					</p>
				{:else if !items.length || (atClear && drawnFrom === items.length && !placed.end.length)}
					<p class="py-20 text-sm text-muted-foreground">
						{items.length
							? 'Chat cleared. New messages show here.'
							: session
								? 'No messages yet. Say hello to Firstmate.'
								: 'Reading the conversation…'}
					</p>
				{/if}

				{#each drawn as item, di (item.id)}
					{@const i = drawnFrom + di}
					{@const grouped = groupedWithPrevious(i)}
					{@const v = view(item.id)}
					{#each placed.before.get(i) ?? [] as d (d.id)}{@render decisionEntry(d)}{/each}
					{#each batches.before.get(i) ?? [] as b (b.id)}{@render batchEntry(b)}{/each}
					{#each sounded.before.get(i) ?? [] as c (c.id)}{@render soundingsEntry(c)}{/each}
					{#each soundingsAsks.before.get(i) ?? [] as a (a.id)}{@render askEntry(a)}{/each}
					{@const pr = progress.get(item.id)}
					{#if discussed.hidden.has(item.id)}
						<!-- In its decision's thread. -->
					{:else if pr?.first === item.id}
						{@render progressLine(pr)}
					{/if}
					{#if discussed.hidden.has(item.id) || v === 'hide' || (pr && !openProgress[pr.first])}
						<!-- In its decision's thread, another thread's, or folded routine progress. -->
					{:else if item.kind === 'user'}
						{@const reply = parseReply(item.text)}
						{@const sent = parseAttachments(parseThread(reply.body).text)}
						{@const tag = tagged.users.get(item.id) ?? UNSORTED_TAG}
						{@const prevAt = previousShown(i)}
						{@const brief = !reply.to ? readBrief(sent.text) : null}
						<article
							class="msg msg-captain {grouped ? 'msg-grouped' : ''}"
							aria-label="You, {time(item.at)}"
						>
							{#if grouped}<span class="msg-gutter" aria-hidden="true"></span>{:else}<span
									class="captain-avatar">C</span
								>{/if}
							<div class="min-w-0 flex-1">
								{#if !grouped}
									<header class="msg-head">
										<span class="msg-name">You</span><time datetime={item.at}>{time(item.at)}</time>
										{#if item.queued}<span>· sent while Firstmate was working</span>{/if}
										{@render tagOf(tag, item.id)}
									</header>
								{:else if prevAt < 0 || lastTopic(items[prevAt]) !== tag.topic}
									<div class="msg-tagline">{@render tagOf(tag, item.id)}</div>
								{/if}
								{#if brief}
									<div class="flex justify-end" data-bubble={item.id}>
										<LiveBrief minutes={brief.minutes} body={brief.body} />
									</div>
								{:else if reply.to || sent.text}<div class="bubble-row">
										<div
											class="bubble bubble-captain {item.command ? 'font-mono text-sm' : ''}"
											data-bubble={item.id}
											use:swipeToReply={via && !item.command
												? () => startReply('captain', item.text, item.id)
												: null}
										>
											{#if reply.to}{@render quote(
													reply.to,
													original(reply.to, i)
												)}{/if}{@render captainText(sent.text, true)}
										</div>
										{#if via && !item.command}{@render replyButton(
												item.id,
												'captain',
												item.text
											)}{/if}
									</div>{/if}
								{#if sent.files.length}<SentFiles files={sent.files} />{/if}
							</div>
						</article>
					{:else if item.kind === 'session'}
						<div
							class="session-divider"
							role="separator"
							aria-label="{item.first ? 'Firstmate session started' : 'Firstmate restarted'}, {when(
								item.at
							)}"
							data-session-divider
						>
							<span
								>{item.first ? 'Firstmate session started' : 'Firstmate restarted'} ·
								<time datetime={item.at}>{when(item.at)}</time></span
							>
						</div>
					{:else if item.kind === 'output'}
						<pre
							class="no-scrollbar max-h-80 max-w-[80ch] overflow-auto rounded-lg bg-muted/60 p-3 font-mono text-xs whitespace-pre-wrap text-muted-foreground">{item.text}</pre>
					{:else if item.kind === 'notice'}
						<div class="flex flex-col items-start">
							<button
								class="-ml-3 flex max-w-full cursor-pointer items-center gap-2 rounded-full px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
								aria-expanded={!!openNotice[item.id]}
								onclick={() => (openNotice[item.id] = !openNotice[item.id])}
							>
								<Bell class="size-3.5 shrink-0" aria-hidden="true" />
								<span class="truncate">{item.title} · {time(item.at)}</span>
								<ChevronRight
									class="size-3.5 shrink-0 transition-transform {openNotice[item.id]
										? 'rotate-90'
										: ''}"
									aria-hidden="true"
								/>
							</button>
							{#if openNotice[item.id]}
								<div
									class="mt-2 w-full max-w-[80ch] rounded-lg border bg-card px-4 py-3 text-sm whitespace-pre-wrap text-muted-foreground"
								>
									<LinkedText text={item.detail} />
								</div>
							{/if}
						</div>
					{:else}
						{@const prevAt = previousShown(i)}
						{@const lay = layoutTurn(
							item,
							!current,
							grouped,
							prevAt >= 0 ? lastTopic(items[prevAt]) : null
						)}
						<article
							class="msg msg-firstmate {grouped ? 'msg-grouped' : ''}"
							aria-label="Firstmate, {time(item.at)}"
						>
							{#if grouped}<span class="msg-gutter" aria-hidden="true"></span>{:else}<Avatar
									class="msg-avatar size-8"
								/>{/if}
							<div class="flex min-w-0 flex-1 flex-col gap-2">
								{#if !grouped}
									<header class="msg-head">
										<span class="msg-name">Firstmate</span><time datetime={item.at}
											>{time(item.at)}</time
										>
										{#if lay.head}{@render tagOf(lay.head.tag, lay.head.key)}{/if}
									</header>
								{/if}
								{#each item.parts as part, pi (part.id)}
									{#if part.kind === 'text'}
										{@const asked = forms.get(part.id)}
										{@const words = replyWords(part)}
										{@const shown = lay.parts.get(part.id)}
										{#if shown?.above}<div class="msg-tagline -mb-1">
												{@render tagOf(shown.above.tag, shown.above.key)}
											</div>{/if}
										{#if words && shown?.secs.length}{@const brief = isBriefing(words)}
											<div class="bubble-row">
												<div
													class="chat-md bubble bubble-firstmate {brief ? 'bubble-brief' : ''}"
													data-bubble={part.id}
													data-briefing={brief || undefined}
													use:previewLinks
													use:swipeToReply={via
														? () => startReply('firstmate', words, part.id)
														: null}
												>
													{#if brief}<div class="brief-head">
															<span class="brief-tag">Briefing</span><span class="truncate"
																>Firstmate{chat.title ? ` · ${chat.title}` : ''}</span
															>
														</div>{/if}
													{#if shown.secs.length > 1}
														{#each shown.secs as sec (sec.key)}
															{#if sec.intro}
																<div class="mb-3">
																	<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised by DOMPurify in markdown() -->
																	{@html md(sec.text)}
																</div>
															{:else}
																<div
																	class="thread-section"
																	data-hue={threadHue(sec.tag.topic) ?? undefined}
																>
																	<div class="mb-1">{@render tagOf(sec.tag, sec.key)}</div>
																	<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised by DOMPurify in markdown() -->
																	{@html md(sec.text)}
																</div>
															{/if}
														{/each}
													{:else}
														<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised by DOMPurify in markdown() -->
														{@html md(shown.whole ? words : shown.secs[0].text)}
													{/if}{#if reactions.has(part.id)}<span
															class="thumbs-mark"
															role="img"
															aria-label="You gave this a thumbs-up">👍</span
														>{/if}
												</div>
												{#if via}{@render replyButton(
														part.id,
														'firstmate',
														words
													)}{@render thumbsButton(part.id, words)}{/if}
											</div>{/if}
										{#if words && shown?.secs.length}<DocChips text={words} />{/if}
										{@const tracked = linked.get(part.id)}
										{@const again = formLinks.earlier.get(part.id)}
										{#if asked && tracked && shown?.secs.length}
											<!-- A held decision Firstmate asked here: its own card, as on the Decisions page. -->
											{@render decisionCard(tracked, asked.form)}
										{:else if asked && again && shown?.secs.length}
											<!-- A held decision Firstmate asked again later: its card is there. -->
											<p
												class="flex w-full max-w-[min(100%,40rem)] items-center gap-1.5 rounded-lg border bg-card/60 px-4 py-2 text-xs text-muted-foreground sm:px-5"
												data-chat-form="replaced"
												data-asked-again={again.id}
											>
												<MessageCircleQuestion class="size-3.5 shrink-0" aria-hidden="true" /><span
													>Firstmate asked this decision again below: “{again.card?.title ??
														again.head.question}”</span
												>
											</p>
										{:else if asked && shown?.secs.length}
											<!-- A quick question: answered here only, not a tracked decision. -->
											<div
												class="w-full max-w-[min(100%,40rem)] rounded-lg border border-dashed bg-card/60 px-4 pt-2 pb-3 sm:px-5 {asked.active
													? 'border-sea/60'
													: ''}"
												data-chat-form={asked.active
													? 'open'
													: asked.decided !== null
														? 'answered'
														: asked.dismissed !== null
															? 'dismissed'
															: 'replaced'}
												data-quick-question
											>
												<p
													class="flex items-center gap-1.5 text-xs text-muted-foreground"
													title="Asked here only: it is not on the Decisions page, and answering it closes nothing there"
												>
													<MessageCircleQuestion class="size-3.5" aria-hidden="true" /><span
														>Quick question · not a tracked decision</span
													>
												</p>
												<DecisionForm
													form={asked.form}
													name={part.id}
													canAnswer={asked.active && !!via && !held}
													decided={asked.decided}
													dismissed={asked.dismissed}
													onAnswer={(a, note) => decide(part.id, a, note)}
													onDismiss={(reason) => dismissForm(part.id, reason)}
												/>
												{#if !asked.active && asked.decided === null && asked.dismissed === null}
													<p class="mt-2 text-xs text-muted-foreground">
														A later question from Firstmate replaced this one.
													</p>
												{/if}
											</div>
										{/if}
										{#if shown?.secs.length}
											{#each asks.get(part.id) ?? [] as a, ai (ai)}
												<!-- On a phone its button goes under the words, the full width, so they keep the card's. -->
												<div
													class="flex w-full max-w-[min(100%,40rem)] flex-wrap items-start gap-3 rounded-lg border border-l-[3px] bg-card px-4 py-3 md:flex-nowrap {a.stored
														? 'border-l-success/70'
														: 'border-l-brass'}"
													data-vault-request={a.stored ? 'stored' : 'open'}
												>
													<KeyRound class="mt-0.5 size-4 shrink-0 text-brass" aria-hidden="true" />
													<div class="min-w-0 flex-1">
														<p class="text-sm">
															Firstmate asks for <span class="font-mono font-medium"
																>{a.request.name}</span
															>
														</p>
														{#if a.request.purpose}<p class="mt-0.5 text-sm text-muted-foreground">
																{a.request.purpose}
															</p>{/if}
														{#if a.stored}<p
																class="mt-1 flex items-center gap-1 text-xs text-muted-foreground"
															>
																<CircleCheck
																	class="size-3.5 text-success"
																	aria-hidden="true"
																/>Stored in the vault
															</p>{/if}
													</div>
													<button
														type="button"
														class="shrink-0 cursor-pointer rounded-md border px-3 py-1.5 text-sm transition-colors hover:bg-muted max-md:min-h-11 max-md:w-full"
														onclick={() => addSecret(a.request)}
														>{a.stored ? 'Store again…' : `Add ${a.request.name}…`}</button
													>
												</div>
											{/each}
											{#if allHandsOn && allHands(part.text).shown}<AllHandsCard
													{tasks}
													now={live.now}
												/>{/if}
											{#each matchBridgeCards(part.text, pluginEntries) as { entry, card } (`${entry.key}:${card.key}`)}
												<div
													class="max-w-[80ch] rounded-xl border bg-card p-4"
													data-slot="bridge.card"
												>
													<p class="font-medium">{card.title}</p>
													<div class="mt-2"><Blocks blocks={card.blocks} /></div>
												</div>
											{/each}
										{/if}
										{#each previews.get(part.id) ?? [] as pv (pv.task?.id ?? `url:${pv.url}`)}
											{#if !pv.task}
												<!-- A preview no task reported follows its reply wherever the reply shows. -->
												<ChatPreview preview={pv} {now} />
											{:else}
												{@const ptag = previewTag(pv.task.id, pv.task.projectId)}
												{#if !current || ptag.topic === current}
													<div class="flex flex-col gap-1">
														<div class="msg-tagline">
															{@render tagOf(ptag, `preview:${pv.task.id}`)}
														</div>
														<ChatPreview
															preview={pv}
															project={projectName(pv.task.projectId)}
															{now}
														/>
													</div>
												{/if}
											{/if}
										{/each}
									{:else if part.kind === 'question'}
										<QuestionCard {part} />
									{:else}
										<Activity steps={part.steps} live={isLive(item, pi)} />
										{#each part.steps as step (step.id)}
											{#if apps[step.id]}<ChatApp
													id={step.id}
													app={apps[step.id]}
													bind:open={
														() => !collapsedApps[step.id], (v) => (collapsedApps[step.id] = !v)
													}
												/>{/if}
										{/each}
									{/if}
								{/each}
								{#if lay.hidden}
									<span class="text-xs text-muted-foreground" data-other-threads
										>+ {lay.hidden}
										{lay.hidden === 1 ? 'part' : 'parts'} about other threads</span
									>
								{/if}
								{#if item.interrupted}
									<span class="text-xs text-muted-foreground">Stopped</span>
								{:else if item.done && item.durationMs}
									<span class="worked-for">Worked for {duration(item.durationMs)}</span>
								{/if}
							</div>
						</article>
					{/if}
				{/each}

				{#each placed.end as d (d.id)}{@render decisionEntry(d)}{/each}
				{#each batches.end as b (b.id)}{@render batchEntry(b)}{/each}
				{#each sounded.end as c (c.id)}{@render soundingsEntry(c)}{/each}
				{#each soundingsAsks.end as a (a.id)}{@render askEntry(a)}{/each}
				{#each chatPending as p, pi (p.id)}
					{@const grouped = pi > 0 || lastItem?.kind === 'user'}
					{@const reply = parseReply(p.text)}
					{@const sent = parseAttachments(parseThread(reply.body).text)}
					{@const brief = !reply.to ? readBrief(sent.text) : null}
					<!-- Sent but not in the transcript yet: faded until it lands, then it becomes a normal message. -->
					<article
						class="msg msg-captain {grouped ? 'msg-grouped' : ''}"
						data-pending={p.state}
						aria-label="You, {pendingLabel(p)}"
					>
						{#if grouped}<span class="msg-gutter" aria-hidden="true"></span>{:else}<span
								class="captain-avatar">C</span
							>{/if}
						<div class="min-w-0 flex-1">
							{#if !grouped}
								<header class="msg-head"><span class="msg-name">You</span></header>
							{/if}
							{#if brief}
								<div class="flex justify-end opacity-60">
									<LiveBrief minutes={brief.minutes} body={brief.body} />
								</div>
							{:else if reply.to || sent.text}<div
									class="bubble bubble-captain border-dashed {p.state === 'failed'
										? 'border-danger/60'
										: 'opacity-60'}"
								>
									{#if reply.to}{@render quote(
											reply.to,
											original(reply.to)
										)}{/if}{@render captainText(sent.text, false)}
								</div>{/if}
							{#if sent.files.length}<SentFiles files={sent.files} pending />{/if}
							<p
								class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs {p.state === 'failed'
									? 'text-danger'
									: 'text-muted-foreground'}"
								role="status"
							>
								{#if p.state === 'failed'}
									<CircleX class="size-3.5" aria-hidden="true" />{pendingLabel(p)}
									<button
										class="ml-1 inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium text-foreground hover:bg-muted"
										onclick={() => firstmateChat.retry(p.id, token, working && !waitingOnAnswer)}
										><RotateCw class="size-3" aria-hidden="true" />Retry</button
									>
									<button
										class="cursor-pointer rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted"
										onclick={() => firstmateChat.dismiss(p.id)}>Discard</button
									>
								{:else}
									<LoaderCircle class="size-3 animate-spin" aria-hidden="true" />{pendingLabel(p)}
								{/if}
							</p>
						</div>
					</article>
				{/each}

				{#if picker}
					<PickerCard {picker} {token} onterminal={openTerminal} />
				{:else if signIn}
					<SignInCard {signIn} {token} {tool} onterminal={openTerminal} />
				{:else if inTerminal}
					<TerminalNotice detail={inTerminal.detail} {tool} onterminal={openTerminal} />
				{:else if menu}
					<MenuCard {menu} {token} {tool} onterminal={openTerminal} />
				{:else if working}
					<div class="flex gap-1 py-1" aria-label="Firstmate is working" role="status">
						<span
							class="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]"
						></span>
						<span
							class="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]"
						></span>
						<span class="size-1.5 animate-bounce rounded-full bg-muted-foreground"></span>
					</div>
				{/if}
			</div>
		</div>

		{#if !atBottom}
			<button
				class="absolute bottom-3 left-1/2 flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-xs shadow-sm transition-colors hover:bg-muted"
				onclick={() => scroller?.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' })}
			>
				<ArrowDown class="size-3.5" aria-hidden="true" />Latest
			</button>
		{/if}

		{#if terminalOpen && session?.state === 'ours'}
			<!-- Maximised, the same panel (and its live connection) fills the screen. Esc belongs
			     to Claude Code inside it, so only the buttons (or holding Esc, in full screen) resize it. -->
			<div
				bind:this={terminalPanel}
				class="{terminalFull
					? 'fixed inset-0 z-50'
					: 'absolute inset-x-0 bottom-0 z-20 h-[min(70%,36rem)] border-t shadow-lg'} flex flex-col bg-panel"
				data-firstmate-terminal={terminalFull ? 'full' : 'docked'}
			>
				<div class="flex h-10 shrink-0 items-center gap-2 px-4 text-sm sm:px-6 lg:px-10">
					<SquareTerminal class="size-4 text-muted-foreground" aria-hidden="true" />
					<span class="font-medium">Firstmate’s terminal</span>
					<span class="hidden text-muted-foreground sm:inline"
						>· for anything the chat cannot show</span
					>
					{#if terminalFull && terminalExit}
						<span class="ml-auto hidden text-xs text-muted-foreground sm:inline"
							>{terminalExit === 'hold' ? 'Hold Esc' : 'Esc'} to leave full screen</span
						>
					{/if}
					<button
						class="{terminalFull && terminalExit
							? 'sm:ml-2'
							: ''} ml-auto flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
						aria-label={terminalFull ? 'Restore the terminal' : 'Open the terminal full screen'}
						title={terminalFull ? 'Restore' : 'Full screen'}
						onclick={() => setTerminalFull(!terminalFull)}
						>{#if terminalFull}<Minimize2 class="size-4" />{:else}<Maximize2
								class="size-4"
							/>{/if}</button
					>
					<button
						class="-mr-2 flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
						aria-label="Hide the terminal"
						onclick={() => {
							void setTerminalFull(false);
							terminalOpen = false;
						}}><X class="size-4" /></button
					>
				</div>
				<div class="flex min-h-0 flex-1 flex-col px-2 pb-2">
					<Terminal {token} claudeKeys={!session?.harness || session.harness === 'claude'} />
				</div>
			</div>
		{/if}
	</div>

	<div class="bg-panel px-4 pb-4 sm:px-6 lg:px-10">
		{#if vaultNotice}
			<p
				class="mb-2 flex items-start gap-2 rounded-md border border-success/40 bg-success/5 px-3 py-2 text-sm"
				role="status"
				data-vault-notice
			>
				<span class="min-w-0 flex-1">{vaultNotice}</span>
				<button
					class="-my-0.5 shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
					aria-label="Dismiss"
					onclick={() => (vaultNotice = null)}><X class="size-4" /></button
				>
			</p>
		{/if}
		<OnItLine {tasks} now={live.now} />
		<Composer
			onvault={() => addSecret(null)}
			{via}
			reason={session?.state === 'ours' && !session.canSend
				? 'Open the terminal above to reconnect chat.'
				: (session?.reason ?? null)}
			working={working && !waitingOnAnswer}
			{held}
			{token}
			commands={firstmateChat.commands}
			reply={replyTo}
			oncancelreply={() => (replyTo = null)}
			thread={sendTarget}
			threads={moveTo.filter((t) => t.topic !== UNSORTED)}
			talkArea={chatArea}
			onclear={clearView}
		/>
	</div>
	<VaultAdd
		bind:open={vaultOpen}
		ask={vaultAsk}
		projects={projects.map((p) => p.id)}
		{token}
		onstored={secretStored}
	/>
	{#if reviewing}
		<PreviewWindow
			taskId={reviewing.task.id}
			title={reviewing.task.shortTitle}
			url={reviewing.task.preview?.url ?? ''}
			from={reviewing.from}
			onclose={() => (reviewing = null)}
		/>
	{/if}
</section>
