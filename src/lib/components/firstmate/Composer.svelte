<script lang="ts">
	import { tick } from 'svelte';
	import {
		ArrowUp,
		GitPullRequest,
		AtSign,
		Hash,
		KeyRound,
		LoaderCircle,
		Paperclip,
		Megaphone,
		Plus,
		Reply,
		Square,
		SquareSlash,
		X
	} from '@lucide/svelte';
	import { expandAttachment, UPLOAD_MAX_BYTES } from '$lib/chat/attachments';
	import { attachments } from '$lib/client/attach.svelte';
	import AttachedFiles from './AttachedFiles.svelte';
	import { currentFleet } from '$lib/client/live.svelte';
	import { act, firstmateChat } from '$lib/client/chat.svelte';
	import { chipLabel, compose, expandRef, type Piece, type Ref } from '$lib/chat/refs';
	import { composeReply, type ReplyTo } from '$lib/chat/reply';
	import { commandInThread, slugify, withThread } from '$lib/chat/topics';
	import { isSpecTopic } from '$lib/chat/specs';
	import { commandGroup } from '$lib/chat/commands';
	import type { SlashCommand } from '$lib/types';
	import { dictation, editableTarget } from '$lib/voice/dictation.svelte';
	import MicButton from '$lib/components/wh/MicButton.svelte';
	import { spaceToTalk } from '$lib/voice/spacehold';
	import { composerBus } from './bus.svelte';
	import {
		KIND_WORDS,
		mentionLabel,
		mentionsTo,
		parseRecipients,
		SENDABLE_KINDS,
		toWords,
		type NotifyKind,
		type NotifyTo
	} from '$lib/notifications';

	/**
	 * The message box, pinned under the chat. Enter sends (Shift+Enter is a new
	 * line); "/" at the start opens Firstmate's and Claude Code's commands; "#"
	 * anywhere opens a picker of tasks and pull requests that inserts a chip,
	 * which reaches Firstmate as the task's id and title (see lib/chat/refs.ts).
	 * While Firstmate works, an empty box offers Stop (Escape in the session);
	 * a message typed meanwhile is queued by Claude Code as in the terminal.
	 * The mic dictates into the box (see MicButton); dictated words wait there
	 * like typed ones until the captain sends them. Holding Space over the chat
	 * (`talkArea`) for two seconds dictates too, and letting go sends.
	 * The key opens the Add a secret popup (`onvault`), whose value goes to the
	 * vault, never into this box or the chat.
	 * The paperclip (or a drop on the chat, or a pasted image) attaches files,
	 * which upload at once and are listed under the text (see AttachedFiles);
	 * the message names each one's path on this machine for Firstmate to open.
	 * For a Firstmate session running elsewhere, messages go to its inbox
	 * instead, and commands and Stop are not offered. While a menu is open in the
	 * session (`held`), a message waits in the box rather than landing in it.
	 * Replying to a message shows its quote above the box until it is sent or
	 * cancelled (Escape); the message carries the quote (see lib/chat/reply.ts).
	 * Sent from a thread of the chat, a message names it first (`[project <id>]`,
	 * or `[project <id>/<task>]` with its task, lib/chat/topics.ts), shown above
	 * the box with why it goes there (a reply goes in the thread of the message
	 * it answers); "#" also offers the threads, and picking one (or starting
	 * with `#<thread>`) sends this message there instead. In a New task
	 * conversation (lib/chat/specs.ts) a command of Firstmate's, the captain's
	 * or a plugin's (a skill such as /brainstorming) names the conversation
	 * after its own name, so it runs there with the conversation's context;
	 * Claude Code's own commands still go as typed. `context` (the draft so far,
	 * after Firstmate restarted) goes with the next message.
	 * With `ontellfleet` (Fleet's notifications on), "@" offers the fleet and its people:
	 * a message that mentions them goes to them, as the kind picked beside the mention
	 * (a note, a review request, …), and never to Firstmate. A captain in several team fleets
	 * tells the one they are looking at (`fleetCurrent`), never asked again; with none of
	 * them selected, they pick which beside it (`fleets`), starting at `fleetIn`.
	 */
	let {
		via,
		reason,
		working,
		held = null,
		token,
		commands,
		reply = null,
		oncancelreply,
		thread = null,
		threads = [],
		talkArea = null,
		onvault,
		onclear,
		onnotify,
		ontellfleet,
		fleetPeople = [],
		fleetKind = 'note',
		fleets = [],
		fleetCurrent = null,
		fleetIn = null,
		context = null,
		hint = null
	}: {
		/** session: typed into Wheelhouse's session; inbox: Firstmate's inbox; null: nowhere. */
		via: 'session' | 'inbox' | null;
		/** Why typing is off, shown in place of the placeholder. */
		reason: string | null;
		working: boolean;
		/** Why sending waits for now (a menu is open in the session), or null. */
		held?: string | null;
		token: string;
		commands: SlashCommand[];
		/** The message being replied to, or null. */
		reply?: ReplyTo | null;
		oncancelreply?: () => void;
		/** The thread messages are sent in (the chat's, or the replied message's), or null. */
		thread?: (ThreadOption & SendIn) | null;
		/** The threads a message can be sent in instead. */
		threads?: ThreadOption[];
		/** Where holding Space dictates a message and letting go sends it (see spaceToTalk). */
		talkArea?: HTMLElement | null;
		/** Open the Add a secret popup; no key button without it. */
		onvault?: () => void;
		/** Clear the chat's view; with it, /clear typed alone does this instead of reaching Firstmate. */
		onclear?: () => void;
		/** With it, `/notify …` goes to the fleet instead of Firstmate; true once it is sent. */
		onnotify?: (text: string) => Promise<boolean>;
		/** With it, "@" mentions the fleet, and a message mentioning it goes there; true once sent. */
		ontellfleet?: (m: {
			to: NotifyTo;
			kind: NotifyKind;
			words: string;
			fleet?: string;
		}) => Promise<boolean>;
		/** The fleet's people "@" offers, by login. */
		fleetPeople?: { login: string; name: string }[];
		/** The kind a mention starts as (a review request for a task with a PR). */
		fleetKind?: NotifyKind;
		/** The team fleets the captain is in: with more than one, a mention picks which. */
		fleets?: { slug: string; name: string }[];
		/** The fleet the captain is looking at: while it is one of them, every mention goes there. */
		fleetCurrent?: string | null;
		/** With none of them selected, the fleet a mention starts at, when it is one (else the first). */
		fleetIn?: string | null;
		/** What goes with the next message, after its words (not shown in its bubble). */
		context?: string | null;
		/** The box's placeholder in place of the usual one. */
		hint?: string | null;
	} = $props();

	type ThreadOption = { topic: string; name: string; hue: number | null };
	/** The task within the thread, and why the message goes there, as the box says it. */
	type SendIn = { task?: string | null; taskName?: string | null; why?: string | null };
	/** This message's own thread: undefined follows the chat's, null sends it in none. */
	let chosen = $state<string | null | undefined>(undefined);
	const threadTopic = $derived(thread?.topic ?? null);
	// A new thread picked in the chat takes over from this message's own choice.
	$effect(() => {
		void threadTopic;
		chosen = undefined;
	});
	const sendIn = $derived(chosen === undefined ? threadTopic : chosen);
	const sendInName = $derived(
		sendIn ? ((threads.find((t) => t.topic === sendIn) ?? thread)?.name ?? sendIn) : null
	);
	const sendInHue = $derived(
		sendIn ? ((threads.find((t) => t.topic === sendIn) ?? thread)?.hue ?? null) : null
	);
	/** The thread's task and why, while the message goes in the thread it was given. */
	const sendInOwn = $derived(sendIn && sendIn === thread?.topic ? thread : null);
	/** The thread a leading `#<thread>` names, matched by its id or name. */
	const named = (word: string) => {
		const w = slugify(word);
		return threads.find((t) => t.topic === w || slugify(t.name) === w) ?? null;
	};

	// Starting a reply puts the caret in the box, ready for the answer.
	$effect(() => {
		if (reply && editor && canSend) editor.focus();
	});

	const canSend = $derived(via !== null);
	let filePicker: HTMLInputElement | undefined = $state();
	// Files dropped on the chat land here.
	$effect(() => {
		const files = attachments.dropped;
		if (files.length && canSend) {
			attachments.dropped = [];
			attachments.add(files, token);
			editor?.focus();
		}
	});
	let sentToInbox = $state(false);

	let editor: HTMLDivElement | undefined = $state();
	let empty = $state(true);
	/** Whether the mic is dictating into this box. */
	let dictating = $state(false);
	let mic: MicButton | undefined = $state();

	$effect(() => {
		if (!talkArea) return;
		return spaceToTalk(talkArea, {
			enabled: () => canSend && !!mic,
			start: () => mic?.hold(),
			stop: async () => {
				if (await mic?.release()) void submit();
			}
		});
	});
	/** Phones: the + menu holding Attach files and the key. */
	let extrasOpen = $state(false);
	let stopping = $state(false);
	let error = $state<string | null>(null);

	type Menu = { kind: '/' | '#' | '@'; query: string; node: Text; start: number; end: number };
	let menu = $state<Menu | null>(null);
	let active = $state(0);
	/** Who the message mentions (`@fleet`, `@maya`), and the kind it goes to them as. */
	let mentioned = $state<NotifyTo[]>([]);
	let fleetAs = $state<NotifyKind>('note');
	/** Which fleet it goes to, when the captain is in several. */
	let fleetTo = $state<string | null>(null);
	/** The selected fleet, while it is one of theirs: a mention goes there without asking. */
	const fleetHere = $derived(fleets.find((f) => f.slug === fleetCurrent) ?? null);
	const mentionTo = $derived(mentioned.length ? mentionsTo(mentioned) : null);

	const fleet = $derived(currentFleet());
	const refs = $derived.by((): Ref[] => {
		const name = (id: string) => fleet?.projects.find((p) => p.id === id)?.name ?? null;
		const out: Ref[] = [];
		for (const t of fleet?.tasks ?? []) {
			const project = name(t.projectId);
			out.push({ kind: 'task', id: t.id, title: t.shortTitle, project, url: null });
			const url = t.attention?.url ?? t.pr?.url;
			if (url) out.push({ kind: 'pr', id: t.id, title: t.shortTitle, project, url });
		}
		return out;
	});

	type Item =
		| { kind: 'command'; c: SlashCommand }
		| { kind: 'ref'; r: Ref }
		| { kind: 'thread'; t: ThreadOption }
		| { kind: 'mention'; to: NotifyTo; name: string; sub: string };
	/** Who "@" offers: the fleet, its people, and a login or team typed in full. */
	function mentionItems(q: string): Item[] {
		const out: Item[] = [];
		if (!q || 'fleet everyone all'.split(' ').some((w) => w.startsWith(q)))
			out.push({
				kind: 'mention',
				to: { fleet: true },
				name: 'fleet',
				sub: 'Everyone in the fleet'
			});
		for (const p of fleetPeople)
			if (`${p.login} ${p.name}`.toLowerCase().includes(q))
				out.push({ kind: 'mention', to: { people: [p.login] }, name: p.login, sub: p.name });
		const typed = q && !out.length ? parseRecipients(q) : null;
		if (typed && !('fleet' in typed))
			out.push({ kind: 'mention', to: typed, name: q, sub: toWords(typed) });
		return out.slice(0, 8);
	}
	const items = $derived.by((): Item[] => {
		if (!menu) return [];
		const q = menu.query.toLowerCase();
		if (menu.kind === '@') return mentionItems(q);
		if (menu.kind === '/') {
			if (via !== 'session') return [];
			// Each source stays one group under its heading; within it, names that start with the query first.
			const groups = commands.map(commandGroup).filter((g, i, all) => all.indexOf(g) === i);
			const rank = (c: SlashCommand) => groups.indexOf(commandGroup(c));
			return commands
				.filter((c) => c.name.toLowerCase().includes(q))
				.sort(
					(a, b) =>
						rank(a) - rank(b) || Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q))
				)
				.map((c) => ({ kind: 'command' as const, c }));
		}
		const inThreads = q
			? threads
					.filter((t) => `${t.name} ${t.topic}`.toLowerCase().includes(q))
					.slice(0, 4)
					.map((t) => ({ kind: 'thread' as const, t }))
			: [];
		return [
			...inThreads,
			...refs
				.filter((r) =>
					`${r.title} ${r.project ?? ''} ${r.id} ${r.url ?? ''}`.toLowerCase().includes(q)
				)
				.slice(0, 8)
				.map((r) => ({ kind: 'ref' as const, r }))
		];
	});

	function refresh() {
		if (!editor) return;
		empty = !editor.textContent?.trim() && !editor.querySelector('[data-ref], [data-mention]');
		const was = mentioned.length;
		mentioned = [...editor.querySelectorAll<HTMLElement>('[data-mention]')].map(
			(el) => JSON.parse(el.dataset.mention!) as NotifyTo
		);
		if (!was && mentioned.length) {
			fleetAs = fleetKind;
			fleetTo = fleets.some((f) => f.slug === fleetIn) ? fleetIn : (fleets[0]?.slug ?? null);
		}
		const sel = window.getSelection();
		const node = sel?.anchorNode;
		if (!sel || !sel.isCollapsed || !(node instanceof Text) || !editor.contains(node)) {
			menu = null;
			return;
		}
		const before = node.data.slice(0, sel.anchorOffset);
		const m = before.match(
			ontellfleet ? /(?:^|[\s\u00a0])([/#@])([\w.:-]*)$/ : /(?:^|[\s\u00a0])([/#])([\w.:-]*)$/
		);
		if (!m) {
			menu = null;
			return;
		}
		const start = sel.anchorOffset - m[2].length - 1;
		// "/" commands only at the very start of the message, as in Claude Code.
		if (m[1] === '/') {
			const range = document.createRange();
			range.setStart(editor, 0);
			range.setEnd(node, start);
			if (range.toString().trim() || range.cloneContents().querySelector('[data-ref]')) {
				menu = null;
				return;
			}
		}
		const kind = m[1] as Menu['kind'];
		if (!menu || menu.kind !== kind || menu.query !== m[2]) active = 0;
		menu = { kind, query: m[2], node, start, end: sel.anchorOffset };
	}

	function caretAfter(n: Node) {
		const r = document.createRange();
		r.setStartAfter(n);
		r.collapse(true);
		const sel = window.getSelection();
		sel?.removeAllRanges();
		sel?.addRange(r);
	}

	function chip(ref: Ref): HTMLSpanElement {
		const s = document.createElement('span');
		s.contentEditable = 'false';
		s.dataset.ref = JSON.stringify(ref);
		s.className = 'ref-chip';
		s.textContent = chipLabel(ref);
		s.title = expandRef(ref);
		return s;
	}

	/** A mention of the fleet or its people: the message goes to them, not to Firstmate. */
	function mentionChip(to: NotifyTo): HTMLSpanElement {
		const s = document.createElement('span');
		s.contentEditable = 'false';
		s.dataset.mention = JSON.stringify(to);
		s.className = 'mention-chip';
		s.textContent = mentionLabel(to);
		s.title = `Sent to ${toWords(to)}, not to Firstmate`;
		return s;
	}

	function choose(item: Item) {
		if (!menu || !editor) return;
		const { node, start, end } = menu;
		const r = document.createRange();
		r.setStart(node, start);
		r.setEnd(node, end);
		r.deleteContents();
		let last: Node;
		if (item.kind === 'thread') {
			// The thread is sent as the message's first words, so its "#query" goes.
			chosen = item.t.topic;
			menu = null;
			refresh();
			return;
		} else if (item.kind === 'command') {
			last = document.createTextNode(`/${item.c.name}\u00a0`);
			r.insertNode(last);
		} else if (item.kind === 'mention') {
			last = document.createTextNode('\u00a0');
			r.insertNode(last);
			r.insertNode(mentionChip(item.to));
		} else {
			last = document.createTextNode('\u00a0');
			r.insertNode(last);
			r.insertNode(chip(item.r));
		}
		caretAfter(last);
		menu = null;
		refresh();
	}

	/** "Chat about this" from a rail card: append the task's chip and focus the box. */
	async function insertAtEnd(ref: Ref | null, draft: string | null = null) {
		if (!editor || !canSend) return;
		editor.focus();
		const text = editor.textContent ?? '';
		// eslint-disable-next-line svelte/no-dom-manipulating -- the editor's content is the captain's, never Svelte's
		if (text && !/[\s\u00a0]$/.test(text)) editor.append(document.createTextNode(' '));
		const nodes: Node[] = ref ? [chip(ref), document.createTextNode('\u00a0')] : [];
		if (draft) nodes.push(document.createTextNode(draft));
		if (!nodes.length) return;
		// eslint-disable-next-line svelte/no-dom-manipulating -- the editor's content is the captain's, never Svelte's
		editor.append(...nodes);
		await tick();
		caretAfter(nodes[nodes.length - 1]);
		refresh();
	}

	/** Tell the fleet on a focused task: the box starts with "@fleet", ready for the words. */
	async function mentionAtStart(to: NotifyTo) {
		if (!editor) return;
		if (!editor.querySelector('[data-mention]')) {
			// eslint-disable-next-line svelte/no-dom-manipulating -- the editor's content is the captain's, never Svelte's
			editor.prepend(mentionChip(to), document.createTextNode('\u00a0'));
		}
		editor.focus();
		await tick();
		const r = document.createRange();
		r.selectNodeContents(editor);
		r.collapse(false);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(r);
		refresh();
	}
	$effect(() => {
		const to = composerBus.mention;
		if (to && editor && ontellfleet) {
			composerBus.mention = null;
			void mentionAtStart(to);
		}
	});

	// Taken once the box can take it (the session may still be loading when it arrives).
	$effect(() => {
		const ref = composerBus.pending;
		const draft = composerBus.draft;
		if ((ref || draft) && editor && canSend) {
			composerBus.pending = null;
			composerBus.draft = null;
			void insertAtEnd(ref, draft);
		}
	});

	/** The editor's content as text runs and chips, in order. */
	function pieces(n: Node, root: Node): Piece[] {
		if (n instanceof Text) return [n.data];
		if (!(n instanceof HTMLElement)) return [];
		if (n.dataset.ref) return [JSON.parse(n.dataset.ref) as Ref];
		if (n.dataset.mention) return [];
		if (n.tagName === 'BR') return ['\n'];
		const inner = [...n.childNodes].flatMap((c) => pieces(c, root));
		return n !== root && n.tagName === 'DIV' ? ['\n', ...inner] : inner;
	}

	/**
	 * Send through Firstmate's session, or its inbox when it runs elsewhere. The chat
	 * shows the message at once as a pending bubble, with a retry if it fails.
	 */
	async function deliver(text: string): Promise<boolean> {
		if (!via) return false;
		error = null;
		const r = await firstmateChat.send(text, via, token, working);
		if (!r.ok) return false;
		sentToInbox = via === 'inbox';
		return true;
	}

	async function submit() {
		if (editor?.querySelector('[data-dictation]')) dictation.commit();
		// "/clear" clears the chat's view only: it is never sent, so Firstmate keeps its conversation.
		if (
			editor &&
			onclear &&
			!attachments.drafts.length &&
			compose(pieces(editor, editor)).trim() === '/clear'
		) {
			// eslint-disable-next-line svelte/no-dom-manipulating -- the editor's content is the captain's, never Svelte's
			editor.innerHTML = '';
			empty = true;
			menu = null;
			onclear();
			return;
		}
		// A message mentioning the fleet goes to it, as the kind picked: never to Firstmate.
		if (editor && ontellfleet && mentioned.length) {
			const to = mentionsTo(mentioned);
			if (!to) {
				error = 'A team goes on its own: mention the team, or the fleet and people, not both.';
				return;
			}
			if (attachments.drafts.length) {
				error = 'Files can’t go to the fleet: send them to Firstmate on their own.';
				return;
			}
			error = null;
			const words = compose(pieces(editor, editor)).trim();
			const pick = fleetHere?.slug ?? fleetTo;
			const which = fleets.length > 1 && pick ? { fleet: pick } : {};
			if (await ontellfleet({ to, kind: fleetAs, words, ...which })) {
				// eslint-disable-next-line svelte/no-dom-manipulating -- the editor's content is the captain's, never Svelte's
				editor.innerHTML = '';
				empty = true;
				mentioned = [];
				menu = null;
			}
			return;
		}
		// "/notify <who> <message>" tells the fleet (lib/notifications.ts): never sent to Firstmate.
		const typed = editor ? compose(pieces(editor, editor)).trim() : '';
		if (editor && onnotify && /^\/notify(\s|$)/i.test(typed)) {
			if (await onnotify(typed)) {
				// eslint-disable-next-line svelte/no-dom-manipulating -- the editor's content is the captain's, never Svelte's
				editor.innerHTML = '';
				empty = true;
				menu = null;
			}
			return;
		}
		if (!editor || (empty && !attachments.ready) || !canSend || held || attachments.uploading)
			return;
		// Each attached file follows the words as its own line (see lib/chat/attachments.ts).
		let words = compose(pieces(editor, editor));
		// A leading "#<thread>" sends this message there.
		let topic = sendIn;
		const hash = words.match(/^#([\w.-]+)\s*/);
		const pick = hash ? named(hash[1]) : null;
		if (hash && pick) {
			topic = pick.topic;
			words = words.slice(hash[0].length);
		}
		// A "/" command or "!" shell command goes as typed: a thread tag or quote
		// before it would stop it running.
		const command = /^\s*[/!]/.test(words);
		if (command) words = words.trimStart();
		// A skill or a command of Firstmate's run in a New task conversation runs in it.
		const name = command ? (words.match(/^\/(\S+)/)?.[1] ?? null) : null;
		const inSpec =
			!!name &&
			isSpecTopic(topic) &&
			commands.find((c) => c.name.replace(/^\//, '') === name)?.source !== 'builtin';
		const body = [
			words,
			...attachments.take().map(expandAttachment),
			...(context && (!command || inSpec) ? [context] : [])
		]
			.filter(Boolean)
			.join('\n');
		if (!body) return;
		const filed = inSpec
			? commandInThread(body, topic)
			: command
				? body
				: withThread(body, topic, topic === thread?.topic ? thread?.task : null);
		const text = reply && !command ? composeReply(reply, filed) : filed;
		oncancelreply?.();
		chosen = undefined;
		// Cleared at once: the message shows in the chat as pending, with a retry if it fails.
		// eslint-disable-next-line svelte/no-dom-manipulating -- the editor's content is the captain's, never Svelte's
		editor.innerHTML = '';
		empty = true;
		menu = null;
		editor.focus();
		await deliver(text);
	}

	async function stop() {
		stopping = true;
		error = null;
		const r = await act('/api/firstmate/interrupt', token);
		stopping = false;
		if (!r.ok) error = r.error;
	}

	function onkeydown(e: KeyboardEvent) {
		if (menu && items.length) {
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
				e.preventDefault();
				active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
				return;
			}
			if (e.key === 'Enter' || e.key === 'Tab') {
				e.preventDefault();
				choose(items[active]);
				return;
			}
		}
		if (menu && e.key === 'Escape') {
			e.preventDefault();
			menu = null;
			return;
		}
		if (reply && e.key === 'Escape') {
			e.preventDefault();
			oncancelreply?.();
			return;
		}
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			void submit();
		}
	}

	function onpaste(e: ClipboardEvent) {
		e.preventDefault();
		// Pasted text is typed, even when the clipboard also holds a picture of it;
		// a pasted image or file with no text (a screenshot, say) is attached.
		const text = e.clipboardData?.getData('text/plain') ?? '';
		const files = [...(e.clipboardData?.files ?? [])];
		if (!text && files.length && canSend) {
			attachments.add(files, token, true);
			return;
		}
		document.execCommand('insertText', false, text);
	}

	const placeholder = $derived(
		hint && via
			? hint
			: via === 'session'
				? 'Message Firstmate · / for commands · # for a task or thread'
				: via === 'inbox'
					? 'Message Firstmate’s inbox · # for a task or thread'
					: (reason ?? 'Firstmate is not running here.')
	);
	/** Phones have no room for the hints. */
	const shortPlaceholder = $derived(
		hint && via
			? 'Reply to Firstmate'
			: via === 'session'
				? 'Message Firstmate'
				: via === 'inbox'
					? 'Message Firstmate’s inbox'
					: (reason ?? 'Firstmate is not running here.')
	);
	/** Phones show the mic until there is something to send, then Send in its place. */
	const sendable = $derived(!empty || attachments.ready);
</script>

<div class="relative">
	{#if menu && items.length}
		<div
			class="absolute right-0 bottom-full left-0 z-20 mb-2 no-scrollbar max-h-80 overflow-y-auto rounded-xl border bg-popover p-1.5 shadow-lg"
			role="listbox"
			aria-label={menu.kind === '/'
				? 'Commands'
				: menu.kind === '@'
					? 'The fleet and its people'
					: 'Threads, tasks and pull requests'}
		>
			{#each items as item, i (item.kind === 'command' ? item.c.name : item.kind === 'thread' ? `thread:${item.t.topic}` : item.kind === 'mention' ? `@${item.name}` : `${item.r.kind}:${item.r.id}`)}
				{@const prev = items[i - 1]}
				{#if item.kind === 'command' && (!prev || (prev.kind === 'command' && commandGroup(prev.c) !== commandGroup(item.c)))}
					<div class="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
						{commandGroup(item.c)}
					</div>
				{/if}
				<button
					role="option"
					aria-selected={i === active}
					class="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm {i ===
					active
						? 'bg-muted'
						: ''}"
					onmousedown={(e) => {
						e.preventDefault();
						choose(item);
					}}
					onmouseenter={() => (active = i)}
				>
					{#if item.kind === 'mention'}
						{#if 'fleet' in item.to}<Megaphone
								class="size-4 shrink-0 text-brass"
								aria-hidden="true"
							/>{:else}<AtSign
								class="size-4 shrink-0 text-muted-foreground"
								aria-hidden="true"
							/>{/if}
						<span class="shrink-0 font-medium">@{item.name}</span>
						<span class="min-w-0 truncate text-muted-foreground">{item.sub}</span>
					{:else if item.kind === 'thread'}
						<span
							class="thread-dot mr-0.5 ml-1"
							data-hue={item.t.hue ?? undefined}
							aria-hidden="true"
						></span>
						<span class="min-w-0 truncate">Send in {item.t.name}</span>
						<span class="ml-auto shrink-0 text-xs text-muted-foreground">thread</span>
					{:else if item.kind === 'command'}
						<SquareSlash class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span class="shrink-0 font-medium">/{item.c.name}</span>
						<span class="min-w-0 truncate text-muted-foreground">{item.c.description}</span>
					{:else}
						{#if item.r.kind === 'pr'}
							<GitPullRequest class="size-4 shrink-0 text-sea" aria-hidden="true" />
						{:else}
							<Hash class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						{/if}
						<span class="min-w-0 truncate"
							>{item.r.kind === 'pr' ? `Pull request · ${item.r.title}` : item.r.title}</span
						>
						{#if item.r.project}<span class="ml-auto shrink-0 text-xs text-muted-foreground"
								>{item.r.project}</span
							>{/if}
					{/if}
				</button>
			{/each}
		</div>
	{/if}

	{#if mentioned.length}
		<div class="fleet-bar" data-fleet-mention>
			<Megaphone class="size-4 shrink-0 text-brass" aria-hidden="true" />
			<span class="min-w-0 truncate"
				>{mentionTo ? `To ${toWords(mentionTo)}` : 'A team goes on its own'}</span
			>
			{#if fleets.length > 1 && fleetHere}
				<span class="min-w-0 truncate text-muted-foreground" data-fleet-in>in {fleetHere.name}</span
				>
			{/if}
			<label class="flex shrink-0 items-center gap-1.5">
				<span class="max-sm:sr-only">as</span>
				<select
					class="fleet-kind"
					value={fleetAs}
					onchange={(e) => (fleetAs = e.currentTarget.value as NotifyKind)}
					aria-label="What kind of message"
					data-fleet-kind
					>{#each SENDABLE_KINDS as k (k)}<option value={k} selected={k === fleetAs}
							>{KIND_WORDS[k].name}</option
						>{/each}</select
				>
			</label>
			{#if fleets.length > 1 && !fleetHere}
				<label class="flex min-w-0 items-center gap-1.5">
					<span class="max-sm:sr-only">in</span>
					<select
						class="fleet-kind min-w-0"
						value={fleetTo}
						onchange={(e) => (fleetTo = e.currentTarget.value)}
						aria-label="Which fleet"
						data-fleet-which
						>{#each fleets as f (f.slug)}<option value={f.slug} selected={f.slug === fleetTo}
								>{f.name}</option
							>{/each}</select
					>
				</label>
			{/if}
			<span class="ml-auto shrink-0 text-muted-foreground max-sm:hidden">Not sent to Firstmate</span
			>
		</div>
	{/if}
	{#if !mentioned.length && (sendIn || (thread && chosen === null))}
		<div
			class="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground max-md:hidden"
			data-send-in
		>
			{#if sendIn}
				<span>Sent in</span>
				<span class="thread-tag pointer-events-none" data-hue={sendInHue ?? undefined}
					>{sendInName}{#if sendInOwn?.taskName}<span class="thread-tag-task" aria-hidden="true"
							>›</span
						>{sendInOwn.taskName}{/if}</span
				>
				<button
					class="cursor-pointer rounded px-1 hover:bg-muted hover:text-foreground"
					aria-label="Send this message in no thread"
					title="Send this message in no thread"
					onclick={() => (chosen = null)}><X class="size-3.5" /></button
				>
				{#if sendInOwn?.why}<span class="send-why">{sendInOwn.why}</span>{/if}
			{:else if thread}
				<span>Sent in no thread ·</span>
				<button
					class="cursor-pointer font-medium text-sea hover:underline"
					onclick={() => (chosen = undefined)}>Send in {thread.name}</button
				>
			{/if}
		</div>
	{/if}
	{#if reply}
		<div class="reply-draft" role="group" aria-label="Replying to a message">
			<Reply class="size-4 shrink-0 text-sea" aria-hidden="true" />
			<div class="min-w-0 flex-1">
				<p class="text-xs font-medium text-sea">
					Replying to {reply.who === 'firstmate' ? 'Firstmate' : 'yourself'}
				</p>
				<p class="truncate text-sm text-muted-foreground">{reply.snippet}</p>
			</div>
			<button
				class="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
				aria-label="Cancel the reply"
				title="Cancel the reply (Esc)"
				onclick={() => oncancelreply?.()}><X class="size-4" /></button
			>
		</div>
	{/if}
	<div
		class="rounded-xl border bg-card/75 focus-within:ring-2 focus-within:ring-ring/30 {canSend
			? ''
			: 'opacity-70'} {reply ? 'rounded-t-none' : ''}"
	>
		<div class="flex items-end gap-2 p-2.5 pl-2 max-md:flex-wrap max-md:gap-y-1">
			<input
				bind:this={filePicker}
				type="file"
				multiple
				class="hidden"
				tabindex="-1"
				aria-hidden="true"
				onchange={(e) => {
					attachments.add([...(e.currentTarget.files ?? [])], token);
					e.currentTarget.value = '';
					editor?.focus();
				}}
			/>
			<!-- Phones: one + for the extras, so the words get the width. -->
			<div class="relative shrink-0 md:hidden">
				<button
					type="button"
					aria-label="Attach files or add a secret"
					aria-expanded={extrasOpen}
					aria-haspopup="menu"
					disabled={!canSend}
					onclick={() => (extrasOpen = !extrasOpen)}
					class="flex size-11 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
				>
					<Plus class="size-5" />
				</button>
				{#if extrasOpen}
					<button
						class="fixed inset-0 z-20 cursor-default"
						aria-label="Close"
						tabindex="-1"
						onclick={() => (extrasOpen = false)}
					></button>
					<div
						class="absolute bottom-full left-0 z-30 mb-2 flex w-60 flex-col rounded-xl border bg-popover p-1.5 shadow-lg"
						role="menu"
						aria-label="Add to the message"
						data-composer-extras
					>
						<button
							type="button"
							role="menuitem"
							class="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-muted"
							onclick={() => {
								extrasOpen = false;
								filePicker?.click();
							}}><Paperclip class="size-4 text-muted-foreground" />Attach files</button
						>
						{#if onvault}
							<button
								type="button"
								role="menuitem"
								class="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-base hover:bg-muted"
								onclick={() => {
									extrasOpen = false;
									onvault();
								}}><KeyRound class="size-4 text-muted-foreground" />Add a secret</button
							>
						{/if}
					</div>
				{/if}
			</div>
			<button
				type="button"
				aria-label="Attach files"
				title="Attach files (or drop them on the chat, or paste an image), up to {UPLOAD_MAX_BYTES /
					(1024 * 1024)} MB each"
				disabled={!canSend}
				onclick={() => filePicker?.click()}
				class="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 max-md:hidden"
			>
				<Paperclip class="size-4" />
			</button>
			{#if onvault}
				<button
					type="button"
					aria-label="Add a secret to the vault"
					title="Add a secret to the vault: its value goes to the Keychain, never into the chat"
					onclick={onvault}
					class="-ml-1 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-md:hidden"
				>
					<KeyRound class="size-4" />
				</button>
			{/if}
			{#if mentioned.length}
				<!-- To the fleet: no thread of Firstmate's. -->
			{:else if sendIn}
				<!-- A phone: the thread rides in the box, before the words. -->
				<span class="send-chip md:hidden" data-send-in-inline
					><span class="thread-tag pointer-events-none" data-hue={sendInHue ?? undefined}
						><span class="thread-tag-name">{sendInOwn?.taskName ?? sendInName}</span></span
					><button
						type="button"
						aria-label="Send this message in no thread"
						title="{sendInName}{sendInOwn?.taskName
							? ` › ${sendInOwn.taskName}`
							: ''}{sendInOwn?.why ? ` · ${sendInOwn.why}` : ''}. Tap to send it in no thread"
						class="touch-target"
						onclick={() => (chosen = null)}><X class="size-3.5" aria-hidden="true" /></button
					></span
				>
			{:else if thread && chosen === null}
				<span class="send-chip md:hidden" data-send-in-inline
					><button
						type="button"
						class="send-chip-none touch-target"
						onclick={() => (chosen = undefined)}>No thread</button
					></span
				>
			{/if}
			<div
				bind:this={editor}
				contenteditable={canSend ? 'true' : 'false'}
				role="textbox"
				tabindex={canSend ? 0 : -1}
				aria-multiline="true"
				aria-label="Message Firstmate"
				aria-disabled={!canSend}
				data-placeholder={placeholder}
				data-placeholder-short={shortPlaceholder}
				class="editor no-scrollbar max-h-48 min-h-10 min-w-0 flex-1 overflow-y-auto py-2 text-base leading-relaxed whitespace-pre-wrap outline-none {empty
					? 'is-empty'
					: ''} {canSend ? '' : 'cursor-not-allowed'}"
				oninput={refresh}
				onkeyup={(e) => {
					if (!['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) refresh();
				}}
				onclick={refresh}
				onblur={() => setTimeout(() => (menu = null), 100)}
				{onkeydown}
				{onpaste}
			></div>
			<div class="contents {sendable && !dictating ? 'max-md:hidden' : ''}">
				<MicButton
					bind:this={mic}
					field={editor}
					target={() => editableTarget(editor!, refresh)}
					label="Dictate a message"
					disabled={!canSend}
					bind:listening={dictating}
				/>
			</div>
			{#if working && empty && !attachments.drafts.length && via === 'session'}
				<button
					aria-label="Stop Firstmate"
					title="Stop what Firstmate is doing (Escape)"
					disabled={stopping}
					onclick={stop}
					class="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-sea text-on-accent transition-opacity disabled:opacity-40 max-md:size-11"
				>
					{#if stopping}<LoaderCircle class="size-4 animate-spin" />{:else}<Square
							class="size-3.5 fill-current"
						/>{/if}
				</button>
			{:else}
				<button
					aria-label="Send"
					disabled={(empty && !attachments.ready) || !canSend || !!held || attachments.uploading}
					onclick={submit}
					class="flex size-10 shrink-0 max-md:size-11 {sendable
						? ''
						: 'max-md:hidden'} cursor-pointer items-center justify-center rounded-full bg-sea text-on-accent transition-opacity disabled:cursor-not-allowed disabled:opacity-30"
				>
					<ArrowUp class="size-4" />
				</button>
			{/if}
		</div>
		<AttachedFiles />
	</div>
	{#if error}<p class="mt-2 text-sm text-danger" role="alert">{error}</p>
	{:else if held}<p class="mt-2 text-xs text-muted-foreground" data-held>{held}</p>
	{:else if attachments.uploading}<p class="mt-2 text-xs text-muted-foreground">
			Send waits until the files finish uploading.
		</p>
	{:else if via === 'inbox'}<p class="mt-2 text-xs text-muted-foreground">
			{sentToInbox
				? 'Sent to Firstmate’s inbox. It reads it at its next turn, and its reply appears here.'
				: 'Firstmate runs in another terminal, so messages go to its inbox.'}
		</p>{/if}
</div>

<style>
	.editor.is-empty::before {
		content: attr(data-placeholder);
		color: var(--muted-foreground);
		pointer-events: none;
		position: absolute;
	}
	@media (width < 48rem) {
		/* The short hint, kept inside the box rather than under its buttons. */
		.editor {
			position: relative;
		}
		.editor.is-empty::before {
			content: attr(data-placeholder-short);
			inset-inline: 0;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}
	}
	.editor :global(.dictation-forming) {
		color: var(--muted-foreground);
	}
	.editor :global(.mention-chip) {
		display: inline-block;
		margin: 0 1px;
		padding: 0 0.45em;
		border-radius: 0.375rem;
		background: color-mix(in oklab, var(--brass) 16%, transparent);
		color: var(--brass);
		font-size: 0.875em;
		font-weight: 500;
		line-height: 1.6;
		white-space: nowrap;
		user-select: all;
	}
	.fleet-bar {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		margin-bottom: 0.375rem;
		font-size: 0.75rem;
	}
	.fleet-kind {
		max-width: 11rem;
		min-height: 1.75rem;
		border-radius: 0.375rem;
		border: 1px solid var(--border);
		background: var(--background);
		padding: 0 0.375rem;
		font-size: 0.75rem;
		color: var(--foreground);
	}
	@media (width < 48rem) {
		.fleet-kind {
			min-height: 2.75rem;
			font-size: 1rem;
		}
	}
	.editor :global(.ref-chip) {
		display: inline-block;
		margin: 0 1px;
		padding: 0 0.45em;
		border-radius: 0.375rem;
		background: color-mix(in oklab, var(--sea) 14%, transparent);
		color: var(--sea);
		font-size: 0.875em;
		font-weight: 500;
		line-height: 1.6;
		white-space: nowrap;
		user-select: all;
	}
</style>
