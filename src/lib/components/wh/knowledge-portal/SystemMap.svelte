<script lang="ts">
	import {
		kindStyle,
		MAP,
		type KnowledgeMap,
		type MapEdge,
		type MapRel
	} from '$lib/knowledge-portal';
	import { portalHref } from '$lib/portal';

	/**
	 * The team's systems drawn as a map: a lane per repository, a box per service or datastore,
	 * and an arrow per call or dependency. Picking a system lights it, what it reaches and what
	 * reaches it, and dims the rest. Compact, it fits its width and each system opens its page.
	 */
	let {
		map,
		team,
		selected = null,
		onselect,
		rels = ['calls', 'depends_on'],
		compact = false
	}: {
		map: KnowledgeMap;
		team: string;
		selected?: string | null;
		onselect?: (id: string | null) => void;
		rels?: MapRel[];
		compact?: boolean;
	} = $props();

	const W = MAP.laneWidth - 20;
	const H = MAP.nodeHeight;
	const byId = $derived(new Map(map.nodes.map((n) => [n.id, n])));
	const edges = $derived(map.edges.filter((e) => rels.includes(e.rel)));
	const near = $derived(
		selected
			? new Set([
					selected,
					...edges.flatMap((e) =>
						e.source === selected ? [e.target] : e.target === selected ? [e.source] : []
					)
				])
			: null
	);
	const lit = (e: MapEdge) => !!selected && (e.source === selected || e.target === selected);

	function path(e: MapEdge): string {
		const a = byId.get(e.source)!;
		const b = byId.get(e.target)!;
		const ay = a.y + H / 2;
		const by = b.y + H / 2;
		if (a.lane === b.lane) {
			const x = a.x + W;
			const bend = 28 + Math.min(40, Math.abs(by - ay) / 6);
			return `M ${x} ${ay} C ${x + bend} ${ay}, ${x + bend} ${by}, ${x + 2} ${by}`;
		}
		const right = b.lane > a.lane;
		const x1 = right ? a.x + W : a.x;
		const x2 = right ? b.x - 2 : b.x + W + 2;
		const mid = (x1 + x2) / 2;
		return `M ${x1} ${ay} C ${mid} ${ay}, ${mid} ${by}, ${x2} ${by}`;
	}
	const short = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
	const pick = (id: string) => onselect?.(selected === id ? null : id);
</script>

<div class={compact ? '' : 'overflow-x-auto overscroll-x-contain'} data-testid="system-map">
	<svg
		viewBox="0 0 {map.width} {map.height}"
		width={compact ? '100%' : map.width}
		height={compact ? undefined : map.height}
		class="block max-w-none select-none"
		role="group"
		aria-label="How the team’s systems connect: {map.nodes.length} systems, {edges.length} links"
	>
		<defs>
			<marker
				id="km-arrow"
				viewBox="0 0 10 10"
				refX="9"
				refY="5"
				markerUnits="userSpaceOnUse"
				markerWidth="9"
				markerHeight="9"
				orient="auto-start-reverse"
				><path d="M0 0 L10 5 L0 10 z" fill="var(--muted-foreground)" /></marker
			>
			<marker
				id="km-arrow-lit"
				viewBox="0 0 10 10"
				refX="9"
				refY="5"
				markerUnits="userSpaceOnUse"
				markerWidth="9"
				markerHeight="9"
				orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="var(--gold)" /></marker
			>
		</defs>

		{#each map.lanes as lane, i (lane.label + i)}
			<rect
				x={lane.x}
				y="8"
				width={MAP.laneWidth - 8}
				height={map.height - 16}
				rx="10"
				fill={i % 2 ? 'transparent' : 'var(--muted)'}
				fill-opacity="0.45"
				stroke="var(--hair)"
				stroke-dasharray={lane.repo ? undefined : '4 4'}
			/>
			<text
				x={lane.x + 14}
				y="36"
				class="fill-muted-foreground font-mono text-[11px] tracking-wider uppercase"
				>{short(lane.label, 26)}</text
			>
		{/each}

		{#each edges as e (e.source + e.rel + e.target)}
			<path
				d={path(e)}
				fill="none"
				stroke={lit(e) ? 'var(--gold)' : 'var(--muted-foreground)'}
				stroke-width={lit(e) ? 2 : 1.1}
				stroke-dasharray={e.rel === 'depends_on' ? '5 4' : undefined}
				opacity={selected ? (lit(e) ? 1 : 0.12) : 0.45}
				marker-end={lit(e) ? 'url(#km-arrow-lit)' : 'url(#km-arrow)'}
			/>
		{/each}

		{#each map.nodes as n (n.id)}
			{@const tone = kindStyle(n.type).tone}
			{@const on = selected === n.id}
			{@const dim = near && !near.has(n.id)}
			{#snippet box()}
				<rect
					x={n.x}
					y={n.y}
					width={W}
					height={H}
					rx="8"
					fill="var(--card)"
					stroke={on ? 'var(--gold)' : tone}
					stroke-width={on ? 2.2 : 1.1}
					stroke-opacity={on ? 1 : 0.6}
				/>
				<rect x={n.x} y={n.y + 8} width="3" height={H - 16} rx="1.5" fill={tone} />
				<text x={n.x + 14} y={n.y + 20} class="fill-foreground text-[13px] font-medium"
					>{short(n.name)}</text
				>
				<text x={n.x + 14} y={n.y + 36} class="fill-muted-foreground text-[11px]"
					>{kindStyle(n.type).one.toLowerCase()}</text
				>
			{/snippet}
			<g opacity={dim ? 0.3 : 1} class="transition-opacity" data-node={n.id}>
				<title>{n.title}</title>
				{#if compact || !onselect}
					<a href={portalHref(team, n.id)} aria-label={n.name}>{@render box()}</a>
				{:else}
					<g
						role="button"
						tabindex="0"
						aria-pressed={on}
						aria-label={n.name}
						class="cursor-pointer focus:outline-none"
						onclick={() => pick(n.id)}
						onkeydown={(ev) => {
							if (ev.key === 'Enter' || ev.key === ' ') {
								ev.preventDefault();
								pick(n.id);
							}
						}}>{@render box()}</g
					>
				{/if}
			</g>
		{/each}
	</svg>
</div>
