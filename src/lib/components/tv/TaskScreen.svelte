<script lang="ts">
	import { getContext } from 'svelte';
	import type { TvFocus } from '$lib/client/tvfocus';
	import { hhmm, type TvDecision, type TvLane, type TvTask, type TvTaskDetail } from '$lib/tv';
	import Icon from './Icon.svelte';
	import Track from './Track.svelte';

	/**
	 * One task: its passage, large, and tabs that switch as focus reaches them: the
	 * Overview (callout, facts, actions, the preview's thumbnail), the Live preview (OK
	 * opens it full screen) and the Timeline (the crew's lanes; the D-pad walks the events).
	 */
	let {
		task,
		detail,
		decision,
		preview,
		ondecline,
		onphone,
		onvoice,
		onpreview,
		ondecisions
	}: {
		task: TvTask;
		detail: TvTaskDetail | null;
		decision: TvDecision | null;
		/** The task's preview, where this page can frame it. */
		preview: string | null;
		ondecline: (d: TvDecision) => void;
		onphone: (d: TvDecision) => void;
		onvoice: () => void;
		onpreview: () => void;
		ondecisions: () => void;
	} = $props();

	const focus = getContext<TvFocus>('tvfocus');
	type Tab = 'overview' | 'preview' | 'timeline';
	let tab = $state<Tab>('overview');
	let mark = $state<{ t: string; x: string } | null>(null);
	let root = $state<HTMLElement>();

	$effect(() => {
		const el = root;
		if (!el) return;
		const on = (e: Event) => {
			const t = e.target as HTMLElement;
			if (t.dataset.tab) tab = t.dataset.tab as Tab;
			if (t.dataset.mk !== undefined) {
				const [li, mi] = t.dataset.mk.split(':').map(Number);
				const lane = lanes[li];
				const m = lane?.marks[mi];
				if (m) mark = { t: `${hhmm(m.at)} · ${lane.name}`, x: m.text };
			}
		};
		el.addEventListener('tvfocus', on);
		return () => el.removeEventListener('tvfocus', on);
	});

	/** OK on a tab goes into its panel. */
	function enter() {
		const first = root?.querySelector<HTMLElement>('.panel [data-f]');
		if (first) focus.set(first);
	}

	const lanes = $derived<TvLane[]>(detail?.lanes ?? []);
	const W = 1240;
	const x = (t: number) =>
		detail
			? Math.max(0, Math.min(W, ((t - detail.from) / Math.max(1, detail.to - detail.from)) * W))
			: 0;
	const ticks = $derived.by(() => {
		if (!detail) return [];
		const span = detail.to - detail.from;
		return [0, 0.25, 0.5, 0.75].map((f) => detail.from + span * f);
	});
	const SWATCH: Record<TvLane['tone'], string> = {
		captain: 'var(--seg-captain)',
		build: 'var(--seg-build)',
		review: 'var(--seg-review)',
		ci: 'var(--seg-ci)',
		deciding: 'var(--seg-deciding)'
	};
	const statColor = $derived(task.tone === 'muted' ? 'muted' : task.tone);
</script>

<section class="screen" bind:this={root}>
	<div class="head">
		<div class="crumb">
			<span class="back">Back</span> Bridge <span>›</span>
			<span class="dot"></span>
			<span>{task.project}</span>
		</div>
		<div class="titlebar">
			<h1>{task.title}</h1>
			<div class="stat t-{statColor}">{task.status}</div>
		</div>
		<Track steps={task.steps} tone={task.tone} busy={task.busy} big class="task-track" />
		<div class="tabs" data-group="tabs">
			<button
				type="button"
				tabindex="-1"
				class="tab"
				class:sel={tab === 'overview'}
				data-f
				data-tab="overview"
				onclick={enter}>Overview</button
			>
			<button
				type="button"
				tabindex="-1"
				class="tab"
				class:sel={tab === 'preview'}
				data-f
				data-tab="preview"
				onclick={enter}>Live preview</button
			>
			<button
				type="button"
				tabindex="-1"
				class="tab"
				class:sel={tab === 'timeline'}
				data-f
				data-tab="timeline"
				onclick={enter}>Timeline</button
			>
		</div>
	</div>

	{#if tab === 'overview'}
		<div class="panel">
			<div class="ov">
				<div>
					<div class="callout" class:plain={!decision}>
						<h4>{detail?.headline ?? task.status}</h4>
						<p>{detail?.body ?? task.line ?? 'Firstmate is on it.'}</p>
					</div>
					{#if detail}
						<div class="facts">
							{#each detail.facts as f (f.label)}<div><b>{f.value}</b>{f.label}</div>{/each}
						</div>
					{/if}
					<div class="actions" data-group="acts">
						{#if decision && !decision.sent}
							{#if decision.phone}
								<button
									type="button"
									tabindex="-1"
									class="btn gold"
									data-f
									onclick={() => onphone(decision)}
								>
									<Icon name="phone" />Send to my phone
								</button>
							{:else if decision.picks}
								<button type="button" tabindex="-1" class="btn gold" data-f onclick={ondecisions}
									>Open the decision</button
								>
							{:else}
								<div class="btn gold" data-f data-hold={decision.id}>
									<span class="fill"></span><Icon name="check" />{decision.approve}<span
										class="hint">Hold OK</span
									>
								</div>
								<button
									type="button"
									tabindex="-1"
									class="btn"
									data-f
									onclick={() => ondecline(decision)}>Decline…</button
								>
							{/if}
						{:else if decision?.sent}
							<span class="btn" style="border-style: dashed"><Icon name="check" />Answer sent</span>
						{/if}
						<button type="button" tabindex="-1" class="btn" data-f onclick={onvoice}
							><Icon name="mic" />Reply</button
						>
					</div>
				</div>
				<div>
					{#if preview}
						<button
							type="button"
							tabindex="-1"
							class="thumb"
							data-f
							onclick={onpreview}
							style="display: block; width: 100%"
						>
							<iframe src={preview} title="Live preview" tabindex="-1" loading="lazy"></iframe>
							<div class="lbl">
								<span class="live">LIVE</span><span class="addr">{task.preview}</span><span
									class="ok">OK for full screen</span
								>
							</div>
						</button>
					{:else}
						<div class="callout plain">
							<h4 class="t-muted">No preview yet</h4>
							<p class="t-muted">It appears here once the crewmate serves one.</p>
						</div>
					{/if}
				</div>
			</div>
		</div>
	{:else if tab === 'preview'}
		<div class="panel">
			{#if preview}
				<div class="pv">
					<button type="button" tabindex="-1" class="thumb" data-f onclick={onpreview}>
						<iframe src={preview} title="Live preview" tabindex="-1"></iframe>
						<div class="lbl">
							<span class="live">LIVE</span><span class="addr">{task.preview}</span><span class="ok"
								>OK for full screen</span
							>
						</div>
					</button>
					<div class="side">
						<b>The crewmate’s running app,</b> relayed like any preview. Full screen fills the TV;
						up and down scroll it.<br /><br />
						Clicking into the app needs a pointer, so on the TV a preview is for <b>looking</b>. Try
						it on your phone from the same task.
					</div>
				</div>
			{:else}
				<div class="callout plain" style="max-width: 900px">
					<h4 class="t-muted">No live preview</h4>
					<p class="t-muted">This task hasn’t served one.</p>
				</div>
			{/if}
		</div>
	{:else}
		<div class="panel">
			{#if !detail}
				<p class="empty">Reading the task’s history…</p>
			{:else if !lanes.length}
				<p class="empty">Nothing on the timeline yet.</p>
			{:else}
				<div class="tl" data-group="tl">
					{#each lanes as lane, li (lane.name)}
						<div class="lane">
							<div class="who">
								<span class="sw" style="background: {SWATCH[lane.tone]}"></span>{lane.name}
							</div>
							<div class="bar">
								{#each lane.spans as s, si (si)}
									<i
										class="seg"
										style="left: {x(s.from)}px; width: {Math.max(
											6,
											x(s.to) - x(s.from)
										)}px; background: {SWATCH[lane.tone]}"
									></i>
								{/each}
								{#each lane.marks as m, mi (mi)}
									<button
										type="button"
										tabindex="-1"
										class="mk"
										data-f
										data-mk="{li}:{mi}"
										style="left: {x(m.at)}px; border-color: {SWATCH[lane.tone]}"
										aria-label={m.text}
									></button>
								{/each}
							</div>
						</div>
					{/each}
					<div class="axis">
						<span></span>
						<div class="ticks">
							{#each ticks as t (t)}<span style="left: {x(t)}px">{hhmm(t)}</span>{/each}
							<span style="left: {W}px; color: var(--gold)">now</span>
						</div>
					</div>
					<div class="cap">
						<div class="t">{mark?.t ?? 'Move along the lanes to read what happened'}</div>
						<div class="x">
							{mark?.x ??
								'Each dot is one event. The lanes are the crew: Firstmate, the builder and its helpers, the review and you.'}
						</div>
					</div>
				</div>
			{/if}
		</div>
	{/if}
</section>
