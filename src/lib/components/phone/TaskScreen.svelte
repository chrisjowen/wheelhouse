<script lang="ts">
	import {
		ArrowUpRight,
		ChevronLeft,
		Maximize2,
		MessageSquare,
		SquareTerminal
	} from '@lucide/svelte';
	import { weightOf, type TaskTab } from '$lib/phone';
	import {
		hhmm,
		type TvDecision,
		type TvLane,
		type TvState,
		type TvTask,
		type TvTaskDetail
	} from '$lib/tv';
	import Track from '$lib/components/tv/Track.svelte';
	import DecisionCard from './DecisionCard.svelte';

	/**
	 * One task, focused: a rail across the top with a tick per task (swipe the body, or
	 * use the arrow keys, for the next or the one before), its title, flag and passage,
	 * then Overview (what it is doing or asks, three facts, its own decision, reply and
	 * its terminal), Preview (the crewmate's app, usable, and full screen) and Timeline
	 * (the TV's crew lanes turned on their side, each event written out in full).
	 */
	let {
		view,
		task,
		detail,
		decision,
		tab,
		passkey,
		now,
		full,
		preview,
		busy,
		onback,
		onnav,
		ontab,
		onapprove,
		ondecline,
		onshort,
		onreply,
		onterminal,
		onpreview
	}: {
		view: TvState;
		task: TvTask;
		detail: TvTaskDetail | null;
		decision: TvDecision | null;
		tab: TaskTab;
		passkey: boolean;
		now: number;
		full: string;
		/** Where the task's preview opens from this page, or null. */
		preview: string | null;
		busy: string | null;
		onback: () => void;
		onnav: (id: string) => void;
		ontab: (t: TaskTab) => void;
		onapprove: (d: TvDecision, pick?: string) => void;
		ondecline: (d: TvDecision) => void;
		onshort: () => void;
		onreply: () => void;
		onterminal: () => void;
		onpreview: () => void;
	} = $props();

	const index = $derived(view.tasks.findIndex((t) => t.id === task.id));
	const TONE_VAR: Record<TvLane['tone'], string> = {
		captain: 'var(--seg-captain)',
		build: 'var(--seg-build)',
		review: 'var(--seg-review)',
		ci: 'var(--seg-ci)',
		deciding: 'var(--seg-deciding)'
	};

	/** Every event on every lane, oldest first, with the lanes working at the time. */
	const events = $derived.by(() => {
		if (!detail) return [];
		const lanes = detail.lanes;
		return lanes
			.flatMap((l, lane) => l.marks.map((m) => ({ ...m, lane })))
			.sort((a, b) => a.at - b.at)
			.map((e) => ({
				...e,
				on: lanes.map((l) => l.spans.some((s) => s.from <= e.at && e.at <= s.to))
			}));
	});

	/* ------------------------------------------------------------ swipe for the next */
	let dx = $state(0);
	let snap = $state(false);
	let start: { x: number; y: number; id: number } | null = null;
	let way: 'h' | 'v' | null = null;

	function neighbour(step: 1 | -1): string | null {
		const next = view.tasks[index + step];
		return next ? next.id : null;
	}

	function down(e: PointerEvent) {
		if (e.pointerType === 'mouse' && e.button !== 0) return;
		if ((e.target as HTMLElement).closest('.strip, iframe, input, textarea')) return;
		start = { x: e.clientX, y: e.clientY, id: e.pointerId };
		way = null;
		snap = false;
	}
	function move(e: PointerEvent) {
		if (!start || e.pointerId !== start.id) return;
		const x = e.clientX - start.x;
		const y = e.clientY - start.y;
		if (!way) {
			if (Math.abs(x) > 12 && Math.abs(x) > Math.abs(y) * 1.3) way = 'h';
			else if (Math.abs(y) > 12) {
				way = 'v';
				start = null;
				return;
			}
		}
		if (way === 'h') dx = neighbour(x < 0 ? 1 : -1) ? x : x / 4;
	}
	function up() {
		if (!start) return;
		start = null;
		const id = way === 'h' && Math.abs(dx) > 70 ? neighbour(dx < 0 ? 1 : -1) : null;
		snap = true;
		dx = 0;
		if (id) onnav(id);
	}
</script>

<section class="screen" aria-label="Task">
	<div class="tnav">
		<button type="button" class="back" onclick={onback}
			><ChevronLeft size={20} aria-hidden="true" />Back</button
		>
		<div class="rail" aria-hidden="true">
			{#each view.tasks as t, i (t.id)}
				<i
					class={t.tone === 'muted' ? '' : t.tone}
					class:cur={t.id === task.id}
					class:gap={i > 0 && view.tasks[i - 1].row !== t.row}
				></i>
			{/each}
		</div>
		<span class="tpos">{index + 1}/{view.tasks.length}</span>
	</div>

	<div
		class="tbody"
		class:snap
		style="transform:translateX({dx}px);opacity:{1 - Math.min(Math.abs(dx) / 600, 0.4)}"
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={up}
		role="group"
	>
		<div class="tproj"><span class="dot bg-{task.tone}"></span>{task.project}</div>
		<h1>{task.title}</h1>
		<div class="tstat t-{task.tone}">{task.status}</div>
		<Track steps={task.steps} tone={task.tone} busy={task.busy} big />

		<div class="tabs" role="tablist">
			{#each [['overview', 'Overview'], ['preview', 'Preview'], ['timeline', 'Timeline']] as [id, label] (id)}
				<button
					type="button"
					role="tab"
					class="tab"
					class:sel={tab === id}
					aria-selected={tab === id}
					onclick={() => ontab(id as TaskTab)}>{label}</button
				>
			{/each}
		</div>

		{#if tab === 'overview'}
			<div class="panel">
				<div class="callout" class:plain={!decision}>
					<h4>{detail?.headline ?? task.status}</h4>
					<p>{detail?.body ?? task.line ?? 'Reading the task…'}</p>
				</div>
				{#if detail}
					<div class="facts">
						{#each detail.facts as f (f.label)}<div><b>{f.value}</b>{f.label}</div>{/each}
					</div>
				{/if}
				{#if decision}
					<DecisionCard
						d={decision}
						inline
						weight={weightOf(decision, passkey)}
						busy={busy === decision.id || !view.canAnswer}
						{onapprove}
						{ondecline}
						{onshort}
					/>
				{/if}
				<div class="acts">
					<div class="row2">
						<button type="button" class="btn" onclick={onreply}
							><MessageSquare size={17} aria-hidden="true" />Reply</button
						>
						<button type="button" class="btn" onclick={onterminal}
							><SquareTerminal size={17} aria-hidden="true" />Terminal</button
						>
					</div>
					{#if preview}
						<button type="button" class="btn line-gold" onclick={() => ontab('preview')}
							>Try the preview</button
						>
					{/if}
				</div>
				<a class="deeplink" href={full} data-sveltekit-reload
					>Open this task in full Wheelhouse <ArrowUpRight size={14} aria-hidden="true" /></a
				>
			</div>
		{:else if tab === 'preview'}
			<div class="panel">
				{#if preview}
					<div class="pvbox">
						<div class="pvbar">
							<span class="live">LIVE</span><span class="u">{task.preview}</span>
							<button type="button" class="pill icon" aria-label="Full screen" onclick={onpreview}
								><Maximize2 size={14} aria-hidden="true" /></button
							>
						</div>
						<iframe class="pvframe" src={preview} title="Preview of {task.title}"></iframe>
					</div>
					<a class="deeplink" href={preview} target="_blank" rel="noopener"
						>Open in a tab of its own <ArrowUpRight size={14} aria-hidden="true" /></a
					>
				{:else}
					<p class="empty">This task has no preview running.</p>
				{/if}
			</div>
		{:else}
			<div class="panel">
				{#if !detail}
					<p class="empty">Reading the timeline…</p>
				{:else if !events.length}
					<p class="empty">Nothing on the timeline yet.</p>
				{:else}
					<div class="legend">
						{#each detail.lanes as l (l.name)}<span
								><i style="background:{TONE_VAR[l.tone]}"></i>{l.name}</span
							>{/each}
					</div>
					<div class="tl">
						{#each events as e, i (i)}
							<div class="ev">
								<span class="w">{hhmm(e.at)}</span>
								<span class="lanes">
									{#each detail.lanes as l, j (l.name)}<b
											class:on={e.on[j]}
											class:mk={j === e.lane}
											style="--c:{TONE_VAR[l.tone]}"
										></b>{/each}
								</span>
								<span class="x"
									><span class="who" style="color:{TONE_VAR[detail.lanes[e.lane].tone]}"
										>{detail.lanes[e.lane].name}</span
									>{e.text}</span
								>
							</div>
						{/each}
						<div class="ev">
							<span class="w t-gold">{hhmm(now)}</span><span class="lanes"></span><span
								class="x t-gold">Now</span
							>
						</div>
					</div>
				{/if}
			</div>
		{/if}
	</div>
</section>
