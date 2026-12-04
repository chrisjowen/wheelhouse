<script lang="ts">
	/**
	 * One line on deck: its state as a nautical icon on the left (StateIcon: a ship
	 * sailing while it works, a lighthouse while its checks run, a gold flag when it is
	 * the captain's…, its words as tooltip and label), or with All hands on its
	 * crewmember (CrewAvatar, posed from that state: hauling while it works, jumping
	 * when it is the captain's, under a cloud when it failed…), then what the work
	 * is (or the question asked), and under it its project, its crew when the list
	 * mixes crews, what it is doing and its age, with
	 * Chat about this on hover or focus. Selecting a task's line slides the task
	 * out over the page (`onOpen`, TaskSlideout; `selected` while it is out);
	 * without `onOpen` it opens in place, showing what its card showed (its badges,
	 * what it is doing now or its checks strip, its passage, the time left, its
	 * pull request and live preview, Open and Chat about this). A decision's line
	 * opens it on the Decisions page, where it is answered.
	 */
	import { ArrowUpRight, GitPullRequest, MessageSquare } from '@lucide/svelte';
	import { showsChecks } from '$lib/checks';
	import { ago } from '$lib/format';
	import { decisionHref } from '$lib/handled';
	import {
		DECISION_STATE,
		crewmateOf,
		lineState,
		shortAge,
		type DeckLine,
		type Tone
	} from '$lib/ondeck';
	import { staggerOf } from '$lib/pirates';
	import { goto } from '$app/navigation';
	import { cardHref } from '$lib/inbox';
	import CardPreview from '$lib/components/wh/CardPreview.svelte';
	import ChecksStrip from '$lib/components/wh/ChecksStrip.svelte';
	import StageTrack from '$lib/components/wh/StageTrack.svelte';
	import EtaLine from '$lib/components/wh/insights/EtaLine.svelte';
	import WhereBadge from '$lib/components/wh/mates/WhereBadge.svelte';
	import type { TaskSummary } from '$lib/types';
	import CrewAvatar from './CrewAvatar.svelte';
	import StateIcon from './StateIcon.svelte';

	let {
		line,
		now,
		open,
		project,
		crew = null,
		crewLook = false,
		dim = false,
		selected = false,
		onToggle,
		onOpen,
		onChat
	}: {
		line: DeckLine;
		now: number;
		open: boolean;
		/** The work's project: its full name, and the short tag the line shows. */
		project: { name: string; tag: string } | null;
		/** Whose crew runs it, when the list mixes crews: its short name, and where it runs. */
		crew?: { label: string; title: string } | null;
		/** All hands: lead with the crewmember, not the state's icon. */
		crewLook?: boolean;
		/** Queued or landed work reads quieter. */
		dim?: boolean;
		/** Its task is slid out now. */
		selected?: boolean;
		onToggle: () => void;
		/** Slide the task out, in place of opening it here. */
		onOpen?: (t: TaskSummary) => void;
		onChat: (t: TaskSummary) => void;
	} = $props();

	const CHIP: Record<Tone, string> = {
		danger: 'bg-danger/10 text-danger',
		warning: 'bg-warning/10 text-warning',
		sea: 'bg-sea/10 text-sea',
		muted: 'bg-muted text-muted-foreground',
		busy: 'bg-muted text-foreground',
		success: 'bg-success/10 text-success',
		quiet: 'bg-muted text-muted-foreground'
	};

	const state = $derived(line.kind === 'task' ? lineState(line.task) : DECISION_STATE);
	const mate = $derived(crewmateOf(line));
	const t = $derived(line.kind === 'task' ? line.task : null);
	const detailId = $derived(`deck-${line.key.replace(/[^\w-]/g, '-')}`);
	// The other half of what the line says: the work under its question, or the question over its work.
	const other = $derived(
		t && line.text !== t.shortTitle
			? t.shortTitle
			: t?.attention?.owner === 'captain' && t.attention.text && t.attention.text !== line.text
				? t.attention.text
				: null
	);
	const nowText = $derived(t ? t.activity?.text || t.summary || t.statusLabel : null);
	// The line's second row: its project, what it is doing (when the title does not say), its age.
	const sub = $derived(
		[
			project ? { key: 'project', text: project.tag, title: project.name } : null,
			crew ? { key: 'crew', text: crew.label, title: crew.title } : null,
			(other ?? (nowText && nowText !== line.text ? nowText : null))
				? { key: 'doing', text: (other ?? nowText)!, title: undefined }
				: null,
			line.at ? { key: 'age', text: shortAge(line.at, now), title: ago(line.at, now) } : null
		].filter((b) => b !== null)
	);
	const pr = $derived(t ? (t.attention?.url ?? t.pr?.url ?? null) : null);
	const href = $derived(t ? `/tasks/${encodeURIComponent(t.id)}` : null);
	const slides = $derived(!!(t && onOpen) || line.kind === 'decision');
	const action =
		'flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring';
</script>

<div
	class="group relative flex items-center border-b border-hair transition-colors {open || selected
		? 'bg-muted/70'
		: 'hover:bg-muted/50'}"
>
	{#if selected}<span
			class="absolute inset-y-1.5 -left-1 w-[3px] rounded-full bg-gold"
			aria-hidden="true"
		></span>{/if}
	<button
		type="button"
		data-deck-line
		class="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-2 pr-1 pl-1 text-left focus-visible:outline-2 focus-visible:outline-ring"
		aria-expanded={slides ? undefined : open}
		aria-controls={slides ? undefined : detailId}
		aria-haspopup={slides ? 'dialog' : undefined}
		onclick={() =>
			line.kind === 'decision'
				? void goto(cardHref(line.card.id))
				: slides && t
					? onOpen?.(t)
					: onToggle()}
	>
		{#if crewLook}
			<CrewAvatar
				look={mate.look}
				pose={mate.pose}
				label={state.label}
				stagger={staggerOf(line.key)}
				class="h-[1.9rem] w-6"
			/>
		{:else}
			<StateIcon {state} class="size-5 shrink-0" />
		{/if}
		<span class="min-w-0 flex-1" title={other ? `${line.text} (${other})` : line.text}>
			<span
				class="block truncate text-[0.95rem] font-medium {dim
					? 'text-muted-foreground'
					: 'text-foreground'}">{line.text}</span
			>
			<span class="block truncate text-xs text-muted-foreground">
				{#each sub as bit, i (bit.key)}{#if i}<span class="mx-1" aria-hidden="true">·</span
						>{/if}<span
						title={bit.title}
						class={bit.key === 'crew' ? 'text-brass' : undefined}
						data-project-tag={bit.key === 'project' || undefined}
						data-crew-tag={bit.key === 'crew' || undefined}>{bit.text}</span
					>{/each}
			</span>
		</span>
	</button>
	{#if t}
		<button
			type="button"
			class="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11 pointer-coarse:opacity-100 {open
				? 'opacity-100'
				: ''}"
			aria-label="Chat about {t.shortTitle}"
			title="Chat about this"
			onclick={() => onChat(t)}><MessageSquare class="size-3.5" /></button
		>
	{:else if line.kind === 'decision'}
		<a
			href={decisionHref(line.card.id)}
			class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11 pointer-coarse:opacity-100 {open
				? 'opacity-100'
				: ''}"
			aria-label="Chat about this question"
			title="Chat about this"><MessageSquare class="size-3.5" /></a
		>
	{/if}
</div>

{#if open && !slides}
	<div
		id={detailId}
		class="mt-0.5 mb-2 ml-[0.85rem] border-l-2 border-hair pr-1 pl-3"
		data-deck-detail
	>
		{#if t}
			<div class="flex flex-col gap-2 text-xs">
				<div class="flex flex-wrap items-center gap-1.5">
					<span
						class="flex items-center gap-1 rounded px-1.5 leading-[1.15rem] font-medium {CHIP[
							state.tone
						]}"><StateIcon {state} still decorative class="size-3.5" />{state.label}</span
					>
					<WhereBadge task={t} />
					{#if project}<span class="text-muted-foreground">{project.name}</span>{/if}
					{#if line.at}<span class="ml-auto text-muted-foreground">{ago(line.at, now)}</span>{/if}
				</div>
				{#if other}<p class="leading-snug text-muted-foreground">{other}</p>{/if}
				{#if showsChecks(t)}
					<ChecksStrip pipeline={t.pipeline} busy={t.busy} size="rail" />
				{:else if nowText && nowText !== line.text}
					<p class="leading-snug text-muted-foreground" data-now>{nowText}</p>
				{/if}
				{#if t.passage.steps.length > 1}<div class="pt-1"><StageTrack task={t} /></div>{/if}
				{#if t.eta}<EtaLine eta={t.eta} />{/if}
				{#if pr}
					<a
						href={pr}
						target="_blank"
						rel="noreferrer"
						class="flex items-start gap-1 break-all text-sea hover:underline"
						><GitPullRequest class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{pr}</a
					>
				{/if}
				{#if t.preview}<div class="-mt-2"><CardPreview task={t} /></div>{/if}
				<div class="-ml-1.5 flex flex-wrap gap-0.5">
					<a {href} class={action}><ArrowUpRight class="size-3.5" aria-hidden="true" />Open</a>
					<button type="button" class="{action} cursor-pointer" onclick={() => onChat(t)}
						><MessageSquare class="size-3.5" aria-hidden="true" />Chat about this</button
					>
				</div>
			</div>
		{/if}
	</div>
{/if}
