<script lang="ts">
	import { onMount } from 'svelte';
	import { Minus, Plus, Scan } from '@lucide/svelte';
	import CrewAvatar from '$lib/components/firstmate/CrewAvatar.svelte';
	import { FIRSTMATE, lookOf, staggerOf } from '$lib/pirates';
	import {
		FLAGSHIP,
		FLAGSHIP_LIVERY,
		SHIP_BOX,
		calling,
		depthScale,
		liveryOf,
		ringsFor,
		shipPaths,
		shipWords,
		stations,
		type Ship
	} from '$lib/sea';

	/**
	 * The fleet at sea (lib/sea.ts draws its stations): Firstmate's flagship in
	 * the middle, the work under way circling slowly round it, whatever wants the
	 * captain held in the gold ring in front under its signal flag, the queue
	 * astern. The sea pans (drag) and zooms (wheel, pinch, or the buttons), and
	 * Fit brings the whole fleet back into view; a ship wanting the captain that
	 * is out of view shows as a chip at the edge, pointing to it. Picking a ship
	 * (or a chip) calls `onPick` with its task; the flagship picks Firstmate's
	 * own chat. Reduced motion holds every ship still at its station.
	 */
	let {
		ships,
		selected = null,
		onPick,
		tall = false
	}: {
		ships: Ship[];
		/** The task whose stream is open, or 'firstmate'. */
		selected?: string | null;
		onPick: (id: string) => void;
		/** A phone's tall sea: the rings stand upright. */
		tall?: boolean;
	} = $props();

	let width = $state(0);
	let height = $state(0);
	// A phone, or a sea taller than it is wide (beside a wide chat), stands the rings upright.
	const upright = $derived(tall || height > width * 1.05);
	const rings = $derived(ringsFor(ships, upright));
	const wanting = $derived(calling(ships));

	/** The camera: the world point at the middle of the sea, and its zoom. */
	let cam = $state<{ x: number; y: number; k: number }>({
		x: FLAGSHIP.x,
		y: FLAGSHIP.y + 40,
		k: 0.6
	});
	let camTo: { x: number; y: number; k: number } | null = null;
	/** The captain moved the sea themselves: it stays where they put it until Fit. */
	let steered = $state(false);
	let reduced = false;

	const clampK = (k: number) => Math.min(1.6, Math.max(0.2, k));
	/** The heading's height (its calls included): the fleet fits in the room under it. */
	let hud = $state(120);
	const BOTTOM = 30;
	/** The camera that fits the rings below the heading, with room for the names. */
	function fitted() {
		const w = Math.max(1, width),
			h = Math.max(1, height);
		// A phone's small sea fits what wants the captain, the flagship and its queue; the work
		// under way circles beyond, a pan or pinch away.
		const near = tall && w < 520;
		const spanX = near
			? Math.max(rings.inner.rx, rings.astern.rx) * 2 + 240
			: rings.outer.rx * 2 + 360;
		const spanY = near ? rings.inner.ry + rings.astern.ry + 420 : rings.outer.ry * 2 + 300;
		const top = hud + 20;
		const k = clampK(Math.min(w / spanX, (h - top - BOTTOM) / spanY));
		// The fleet's middle sits in the middle of the room left under the heading.
		return { x: FLAGSHIP.x, y: FLAGSHIP.y + 40 - (top - BOTTOM) / 2 / k, k };
	}
	function fit() {
		steered = false;
		camTo = fitted();
		if (reduced) {
			cam = camTo;
			camTo = null;
		}
	}
	// Until the captain steers it, the sea keeps the whole fleet in view as it changes.
	$effect(() => {
		void width;
		void height;
		void hud;
		void rings;
		if (!steered) fit();
	});

	/** Each ship's place now, and the way it faces: kept outside Svelte, moved every frame. */
	// Never drawn from, only written to the ships' styles: a plain Map.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const at = new Map<string, { x: number; y: number; left: boolean }>();
	const els: Record<string, HTMLElement | null> = $state({});
	const SPEED = 150;
	function toScreen(x: number, y: number) {
		return { x: width / 2 + (x - cam.x) * cam.k, y: height / 2 + (y - cam.y) * cam.k };
	}

	/** Out-of-view ships that want the captain, as chips at the sea's edge pointing to them. */
	let edges = $state<
		{ id: string; x: number; y: number; angle: number; red: boolean; name: string }[]
	>([]);

	onMount(() => {
		reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		let frame = 0;
		let last = performance.now();
		const start = last;
		const step = (now: number) => {
			const dt = Math.min(0.05, (now - last) / 1000);
			last = now;
			if (camTo) {
				const f = 1 - Math.exp(-dt * 5);
				const c = {
					x: cam.x + (camTo.x - cam.x) * f,
					y: cam.y + (camTo.y - cam.y) * f,
					k: cam.k + (camTo.k - cam.k) * f
				};
				if (Math.abs(camTo.x - c.x) < 0.5 && Math.abs(camTo.y - c.y) < 0.5) {
					cam = camTo;
					camTo = null;
				} else cam = c;
			}
			const target = stations(ships, rings, reduced ? 0 : (now - start) / 1000);
			for (const s of ships) {
				const id = s.task.id;
				const goal = target.get(id);
				if (!goal) continue;
				let p = at.get(id);
				if (!p) {
					p = { ...goal, left: false };
					at.set(id, p);
				}
				const dx = goal.x - p.x,
					dy = goal.y - p.y,
					d = Math.hypot(dx, dy);
				if (reduced || d < 0.5) {
					p.x = goal.x;
					p.y = goal.y;
				} else {
					const m = Math.min(d, SPEED * dt);
					p.x += (dx / d) * m;
					p.y += (dy / d) * m;
					if (Math.abs(dx) > 2) p.left = dx < 0;
				}
				const el = els[id];
				if (el) {
					el.style.transform = `translate(${p.x - 60}px, ${p.y}px) scale(${depthScale(p.y, rings).toFixed(3)})`;
					el.style.zIndex = String(Math.round(p.y));
					el.classList.toggle('left', p.left);
					el.classList.toggle('moving', !reduced && d > 3);
				}
			}
			for (const id of at.keys()) if (!ships.some((s) => s.task.id === id)) at.delete(id);
			edges = wanting.flatMap((s) => {
				const p = at.get(s.task.id);
				if (!p) return [];
				const q = toScreen(p.x, p.y - 45);
				const m = 24;
				if (q.x > m && q.x < width - m && q.y > 90 && q.y < height - m) return [];
				const x = Math.min(width - 110, Math.max(110, q.x)),
					y = Math.min(height - 30, Math.max(110, q.y));
				return [
					{
						id: s.task.id,
						x: Math.round(x),
						y: Math.round(y),
						angle: Math.round((Math.atan2(q.y - y, q.x - x) * 180) / Math.PI),
						red: s.flag === 'red',
						name: s.task.shortTitle
					}
				];
			});
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		const visibility = () => {
			cancelAnimationFrame(frame);
			if (!document.hidden) {
				last = performance.now();
				frame = requestAnimationFrame(step);
			}
		};
		document.addEventListener('visibilitychange', visibility);
		// Not passive: the wheel zooms the sea, never scrolls the page.
		sea?.addEventListener('wheel', wheel, { passive: false });
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener('visibilitychange', visibility);
			sea?.removeEventListener('wheel', wheel);
		};
	});

	// Drag to pan; wheel or pinch to zoom about the pointer. The pointers down are never drawn.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const pointers = new Map<number, { x: number; y: number }>();
	let pinch: { d: number; k: number } | null = null;
	let dragged = false;
	function down(e: PointerEvent) {
		dragged = false;
		if ((e.target as Element).closest('button')) return;
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		(e.currentTarget as Element).setPointerCapture?.(e.pointerId);
		if (pointers.size === 2) {
			const [a, b] = [...pointers.values()];
			pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: cam.k };
		}
	}
	function move(e: PointerEvent) {
		const prev = pointers.get(e.pointerId);
		if (!prev) return;
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		camTo = null;
		if (pointers.size === 2 && pinch) {
			const [a, b] = [...pointers.values()];
			cam = { ...cam, k: clampK((pinch.k * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d) };
			steered = dragged = true;
			return;
		}
		const dx = e.clientX - prev.x,
			dy = e.clientY - prev.y;
		if (!dragged && Math.abs(dx) + Math.abs(dy) < 3) return;
		steered = dragged = true;
		cam = { ...cam, x: cam.x - dx / cam.k, y: cam.y - dy / cam.k };
	}
	function up(e: PointerEvent) {
		pointers.delete(e.pointerId);
		if (pointers.size < 2) pinch = null;
	}
	let sea = $state<HTMLDivElement | null>(null);
	function wheel(e: WheelEvent) {
		e.preventDefault();
		camTo = null;
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const mx = e.clientX - r.left - width / 2,
			my = e.clientY - r.top - height / 2;
		const wx = cam.x + mx / cam.k,
			wy = cam.y + my / cam.k;
		const k = clampK(cam.k * Math.exp(-e.deltaY * 0.0015));
		cam = { x: wx - mx / k, y: wy - my / k, k };
		steered = true;
	}
	function zoom(by: number) {
		steered = true;
		camTo = { ...cam, k: clampK(cam.k * by) };
	}
	/** Brings a ship into view, then picks it. */
	function pickAndShow(id: string) {
		const p = at.get(id);
		if (p) {
			const w = toScreen(p.x, p.y);
			if (w.x < 40 || w.x > width - 40 || w.y < 90 || w.y > height - 40) {
				steered = true;
				camTo = { x: p.x, y: p.y - 40, k: Math.max(cam.k, 0.6) };
			}
		}
		onPick(id);
	}

	// Names keep a readable size however far out the sea is zoomed.
	const ik = $derived(Math.min(1.8, Math.max(1, 1 / cam.k)));
	const working = $derived(ships.filter((s) => s.berth === 'under-way').length);
	const queuedCount = $derived(ships.filter((s) => s.berth === 'queued').length);
	const come = $derived(
		`${wanting.length} ${wanting.length === 1 ? 'ship has' : 'ships have'} come in for you.`
	);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="sea"
	data-sea
	bind:clientWidth={width}
	bind:clientHeight={height}
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={up}
	bind:this={sea}
>
	<div
		class="waves"
		aria-hidden="true"
		style:background-position="{-cam.x * cam.k * 0.8}px {-cam.y * cam.k * 0.8}px"
		style:background-size="{160 * cam.k}px {56 * cam.k}px"
	></div>
	<div class="sparkle" aria-hidden="true"></div>
	<div
		class="world"
		style:transform="translate({width / 2 - cam.x * cam.k}px, {height / 2 - cam.y * cam.k}px) scale({cam.k})"
		style:--ik={ik}
	>
		<div
			class="halo"
			style:left="{FLAGSHIP.x}px"
			style:top="{FLAGSHIP.y}px"
			aria-hidden="true"
		></div>
		<div
			class="ring"
			aria-hidden="true"
			style:left="{FLAGSHIP.x}px"
			style:top="{FLAGSHIP.y}px"
			style:width="{rings.outer.rx * 2}px"
			style:height="{rings.outer.ry * 2}px"
		></div>
		<div
			class="inner ring"
			aria-hidden="true"
			style:left="{FLAGSHIP.x}px"
			style:top="{FLAGSHIP.y + 30}px"
			style:width="{rings.inner.rx * 2}px"
			style:height="{rings.inner.ry * 2}px"
		></div>

		<button
			class="ship flagship"
			style:transform="translate({FLAGSHIP.x - 75}px, {FLAGSHIP.y}px)"
			style:z-index={FLAGSHIP.y}
			aria-label="Firstmate: the whole chat"
			aria-pressed={selected === 'firstmate'}
			data-ship="firstmate"
			onclick={() => onPick('firstmate')}
		>
			<span class="rig"
				><span class="bob" style:--st="-1s"
					><span class="flip"
						><svg
							class="hull"
							viewBox={SHIP_BOX}
							shape-rendering="crispEdges"
							preserveAspectRatio="xMidYMax meet"
							aria-hidden="true"
						>
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- our own paths and colours (lib/sea.ts) -->
							{@html shipPaths(FLAGSHIP_LIVERY, 'gold')}</svg
						><CrewAvatar class="crew" look={FIRSTMATE} pose="idle" /></span
					></span
				></span
			>
			<span class="tag flag-tag">First<i>mate</i><small>the whole chat</small></span>
		</button>

		{#each ships as s (s.task.id)}
			<button
				class="ship"
				data-ship={s.task.id}
				data-berth={s.berth}
				bind:this={els[s.task.id]}
				aria-label="{s.task.shortTitle}: {s.state.label}"
				aria-pressed={selected === s.task.id}
				onclick={() => {
					if (!dragged) onPick(s.task.id);
				}}
			>
				<span class="beacon" aria-hidden="true"></span>
				<span class="ripple" aria-hidden="true"></span>
				<span class="rig"
					><span class="wake" aria-hidden="true"></span><span
						class="bob"
						style:--st="{staggerOf(s.task.id)}s"
						><span class="flip"
							><svg
								class="hull"
								viewBox={SHIP_BOX}
								shape-rendering="crispEdges"
								preserveAspectRatio="xMidYMax meet"
								aria-hidden="true"
							>
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- our own paths and colours (lib/sea.ts) -->
								{@html shipPaths(liveryOf(s.task.projectId), s.flag)}</svg
							><CrewAvatar
								class="crew"
								look={lookOf(s.task.id)}
								pose={s.pose}
								stagger={staggerOf(s.task.id)}
							/><span class="lantern" aria-hidden="true"></span></span
						></span
					></span
				>
				<span class="tag"
					>{s.task.shortTitle}<small
						>{s.task.secondMate ? `${s.task.secondMate.id} · ` : ''}{shipWords(s)}</small
					></span
				>
			</button>
		{/each}
	</div>

	<div class="hud" class:compact={upright && width < 520} bind:clientHeight={hud}>
		<h2 class="title">At <i>sea</i></h2>
		<p class="sub">
			{#if wanting.length}<b>{come}</b>{:else}Nothing needs you.{/if}
			{working} under way{queuedCount ? `, ${queuedCount} queued` : ''}.
		</p>
		{#if wanting.length}
			<div class="calls">
				{#each wanting as s (s.task.id)}
					<button
						class="call"
						class:red={s.flag === 'red'}
						aria-pressed={selected === s.task.id}
						onclick={() => pickAndShow(s.task.id)}
						><CrewAvatar class="call-face" look={lookOf(s.task.id)} pose="idle" face /><b
							>{s.state.label}</b
						>{s.task.shortTitle}</button
					>
				{/each}
			</div>
		{/if}
	</div>

	{#each edges as e (e.id)}
		<button
			class="edge"
			class:red={e.red}
			style:left="{e.x}px"
			style:top="{e.y}px"
			aria-label="{e.name}, out of view: show it"
			onclick={() => pickAndShow(e.id)}
			><span class="arrow" style:transform="rotate({e.angle}deg)" aria-hidden="true">➜</span
			>{e.name}</button
		>
	{/each}

	<div class="controls">
		<button aria-label="Zoom in" title="Zoom in" onclick={() => zoom(1.3)}
			><Plus class="size-4" /></button
		>
		<button aria-label="Zoom out" title="Zoom out" onclick={() => zoom(1 / 1.3)}
			><Minus class="size-4" /></button
		>
		<button
			aria-label="Show the whole fleet"
			title="Show the whole fleet"
			aria-pressed={!steered}
			onclick={fit}><Scan class="size-4" /></button
		>
	</div>
</div>

<style>
	.sea {
		--water-1: #eef2ef;
		--water-2: #dfe8e8;
		--water-3: #cfdcdf;
		--wave: 43 84 129;
		--wave-a: 0.16;
		--glow-gold: rgb(168 116 18 / 0.3);
		--glow-red: rgb(185 68 42 / 0.28);
		--halo: rgb(43 84 129 / 0.12);
		--tag-bg: rgb(255 255 255 / 0.88);
		--tag-line: rgb(18 26 35 / 0.12);
		--ring: rgb(18 26 35 / 0.16);
		position: relative;
		height: 100%;
		min-height: 0;
		overflow: hidden;
		touch-action: none;
		user-select: none;
		cursor: grab;
		background: radial-gradient(
			120% 90% at 50% 40%,
			var(--water-1) 0%,
			var(--water-2) 55%,
			var(--water-3) 100%
		);
	}
	:global(.dark) .sea {
		--water-1: #0d1a27;
		--water-2: #08121c;
		--water-3: #04090f;
		--wave: 141 183 230;
		--wave-a: 0.1;
		--glow-gold: rgb(232 176 74 / 0.42);
		--glow-red: rgb(240 138 108 / 0.38);
		--halo: rgb(91 155 255 / 0.15);
		--tag-bg: rgb(10 16 24 / 0.8);
		--tag-line: rgb(255 255 255 / 0.09);
		--ring: rgb(141 183 230 / 0.16);
	}
	.sea:active {
		cursor: grabbing;
	}
	.waves {
		position: absolute;
		inset: 0;
		pointer-events: none;
		opacity: var(--wave-a);
		background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='56'%3E%3Cpath d='M0 40 q20 -9 40 0 t40 0' fill='none' stroke='%232b5481' stroke-width='1.4'/%3E%3C/svg%3E");
	}
	:global(.dark) .waves {
		filter: invert(1) hue-rotate(180deg) brightness(1.5);
	}
	.sparkle {
		position: absolute;
		inset: 0;
		pointer-events: none;
		opacity: 0;
		background-image:
			radial-gradient(1px 1px at 20% 30%, #fff 50%, transparent 51%),
			radial-gradient(1px 1px at 70% 60%, #fff 50%, transparent 51%),
			radial-gradient(1.2px 1.2px at 40% 80%, #fff 50%, transparent 51%),
			radial-gradient(1px 1px at 85% 20%, #fff 50%, transparent 51%);
		background-size: 380px 300px;
		animation: twinkle 6s ease-in-out infinite;
	}
	:global(.dark) .sparkle {
		opacity: 0.35;
	}
	.world {
		position: absolute;
		left: 0;
		top: 0;
		width: 3000px;
		height: 1800px;
		transform-origin: 0 0;
	}
	.halo {
		position: absolute;
		width: 760px;
		height: 520px;
		transform: translate(-50%, -60%);
		border-radius: 50%;
		background: radial-gradient(closest-side, var(--halo), transparent);
		pointer-events: none;
		animation: breathe 6s ease-in-out infinite;
	}
	.ring {
		position: absolute;
		transform: translate(-50%, -50%);
		border-radius: 50%;
		border: 1px dashed var(--ring);
		pointer-events: none;
	}
	.ring.inner {
		border-style: solid;
		border-color: color-mix(in srgb, var(--sea) 35%, transparent);
		box-shadow: inset 0 0 40px -10px var(--glow-gold);
	}

	.ship {
		position: absolute;
		left: 0;
		top: 0;
		width: 120px;
		/* The ship's box ends at its waterline (the point it is placed at), its name hanging below. */
		height: 98px;
		margin-top: -98px;
		padding: 0;
		border: 0;
		background: transparent;
		cursor: pointer;
		transform-origin: 50% 100%;
	}
	.ship:focus-visible {
		outline: none;
	}
	.rig {
		position: absolute;
		left: 0;
		bottom: 0;
		width: 120px;
		height: 98px;
	}
	.bob,
	.flip {
		position: absolute;
		inset: 0;
	}
	.bob {
		animation: bob 3.4s ease-in-out infinite var(--st, 0s);
	}
	.flip {
		transition: transform 0.6s ease;
	}
	.ship:global(.left) .flip {
		transform: scaleX(-1);
	}
	.hull {
		position: absolute;
		left: 0;
		bottom: 0;
		width: 120px;
		height: 92px;
	}
	:global(.dark) .hull {
		filter: drop-shadow(0 0 1px rgb(238 241 243 / 0.4));
	}
	.ship :global(.crew) {
		position: absolute;
		width: 22px;
		height: 28px;
		left: 26px;
		bottom: 25px;
	}
	.wake {
		position: absolute;
		bottom: -4px;
		left: -64px;
		width: 120px;
		height: 16px;
		opacity: 0;
		transition: opacity 1s;
		background: radial-gradient(60% 50% at 100% 50%, rgb(255 255 255 / 0.55), transparent 70%);
		filter: blur(1px);
	}
	.ship:global(.left) .wake {
		left: 64px;
		background: radial-gradient(60% 50% at 0% 50%, rgb(255 255 255 / 0.55), transparent 70%);
	}
	.ship:global(.moving) .wake {
		opacity: 0.9;
	}
	.lantern {
		position: absolute;
		right: 15px;
		bottom: 30px;
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: #ffd27a;
		box-shadow: 0 0 10px 4px rgb(255 190 90 / 0.55);
		opacity: 0;
	}
	:global(.dark) .lantern {
		opacity: 0.9;
	}
	.beacon {
		position: absolute;
		left: 50%;
		bottom: -10px;
		width: 230px;
		height: 120px;
		transform: translateX(-50%);
		border-radius: 50%;
		background: radial-gradient(closest-side, var(--glow-gold), transparent);
		opacity: 0;
		pointer-events: none;
	}
	.ripple {
		position: absolute;
		left: 50%;
		bottom: -8px;
		width: 150px;
		height: 40px;
		transform: translateX(-50%);
		border-radius: 50%;
		border: 1.5px solid var(--sea);
		opacity: 0;
		pointer-events: none;
	}
	[data-berth='call'] .beacon,
	[data-berth='trouble'] .beacon {
		opacity: 1;
		animation: pulse 2.4s ease-in-out infinite;
	}
	[data-berth='trouble'] .beacon {
		background: radial-gradient(closest-side, var(--glow-red), transparent);
	}
	[data-berth='call'] .ripple,
	[data-berth='trouble'] .ripple {
		animation: ripple 2.4s ease-out infinite;
	}
	[data-berth='trouble'] .ripple {
		border-color: var(--danger);
	}
	[data-berth='call'] .bob,
	[data-berth='trouble'] .bob {
		animation-duration: 2.2s;
	}

	.tag {
		position: absolute;
		left: 50%;
		top: calc(100% + 6px);
		width: max-content;
		max-width: 170px;
		transform: translateX(-50%) scale(var(--ik));
		transform-origin: top center;
		padding: 3px 9px 4px;
		border: 1px solid var(--tag-line);
		border-radius: 8px;
		background: var(--tag-bg);
		backdrop-filter: blur(6px);
		box-shadow: 0 4px 14px -6px rgb(0 0 0 / 0.25);
		font-size: 12px;
		line-height: 1.3;
		color: var(--foreground);
		text-align: center;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tag small {
		display: block;
		font: 10px/1.3 var(--font-mono);
		color: var(--muted-foreground);
	}
	[data-berth='call'] .tag {
		border-color: color-mix(in srgb, var(--sea) 60%, transparent);
	}
	[data-berth='call'] .tag small {
		color: var(--sea);
	}
	[data-berth='trouble'] .tag {
		border-color: color-mix(in srgb, var(--danger) 60%, transparent);
	}
	[data-berth='trouble'] .tag small {
		color: var(--danger);
	}
	.ship:hover .tag,
	.ship:focus-visible .tag,
	.ship[aria-pressed='true'] .tag {
		border-color: var(--foreground);
	}
	.ship[aria-pressed='true'] .rig {
		filter: drop-shadow(0 0 10px var(--glow-gold));
	}
	.flagship {
		width: 150px;
		height: 118px;
		margin-top: -118px;
	}
	.flagship .rig {
		width: 150px;
		height: 118px;
	}
	.flagship .hull {
		width: 150px;
		height: 112px;
	}
	.flagship :global(.crew) {
		width: 26px;
		height: 33px;
		left: 34px;
		bottom: 30px;
	}
	.flag-tag {
		top: calc(100% + 8px);
		font-family: var(--font-title);
		font-size: 19px;
		line-height: 1.1;
		padding: 4px 12px 5px;
	}

	.hud {
		position: absolute;
		left: 20px;
		top: 16px;
		z-index: 5;
		max-width: calc(100% - 90px);
		pointer-events: none;
	}
	.hud .title {
		margin: 0;
		font: 400 34px/1 var(--font-title);
		text-shadow: 0 0 12px var(--background);
	}
	.hud .sub {
		margin: 4px 0 0;
		font-size: 13.5px;
		color: var(--muted-foreground);
		text-shadow: 0 0 8px var(--background);
	}
	.hud .sub b {
		color: var(--sea);
		font-weight: 600;
	}
	.compact .title {
		font-size: 26px;
	}
	.compact .sub {
		font-size: 12px;
	}
	.compact .calls {
		flex-wrap: nowrap;
		overflow-x: auto;
		scrollbar-width: none;
		max-width: calc(100vw - 80px);
	}
	.calls {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 10px;
		pointer-events: auto;
	}
	.call,
	.edge {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		padding: 4px 11px 4px 6px;
		border: 1px solid color-mix(in srgb, var(--sea) 55%, transparent);
		border-radius: 99px;
		background: var(--tag-bg);
		backdrop-filter: blur(6px);
		font-size: 12.5px;
		color: var(--foreground);
		cursor: pointer;
		white-space: nowrap;
	}
	.call b {
		font: 500 10px var(--font-mono);
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--sea);
	}
	.call.red,
	.edge.red {
		border-color: color-mix(in srgb, var(--danger) 55%, transparent);
	}
	.call.red b {
		color: var(--danger);
	}
	.call:hover,
	.call[aria-pressed='true'] {
		border-color: var(--foreground);
	}
	.call :global(.call-face) {
		width: 16px;
		height: 13px;
	}
	.edge {
		position: absolute;
		z-index: 6;
		transform: translate(-50%, -50%);
		box-shadow: 0 0 18px -4px var(--glow-gold);
	}
	.edge .arrow {
		display: inline-block;
		color: var(--sea);
		font-weight: 700;
	}
	.edge.red .arrow {
		color: var(--danger);
	}
	.controls {
		position: absolute;
		right: 14px;
		bottom: 16px;
		z-index: 5;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.controls button {
		display: grid;
		place-items: center;
		width: 34px;
		height: 34px;
		border: 1px solid var(--tag-line);
		border-radius: 10px;
		background: var(--tag-bg);
		backdrop-filter: blur(6px);
		color: var(--foreground);
		cursor: pointer;
	}
	.controls button[aria-pressed='true'] {
		border-color: color-mix(in srgb, var(--sea) 55%, transparent);
	}

	@keyframes bob {
		0%,
		100% {
			transform: translateY(0) rotate(-0.7deg);
		}
		50% {
			transform: translateY(-4px) rotate(0.7deg);
		}
	}
	@keyframes pulse {
		50% {
			opacity: 0.55;
		}
	}
	@keyframes ripple {
		0% {
			opacity: 0.7;
			transform: translateX(-50%) scale(0.4);
		}
		100% {
			opacity: 0;
			transform: translateX(-50%) scale(1.5);
		}
	}
	@keyframes twinkle {
		50% {
			opacity: 0.12;
		}
	}
	@keyframes breathe {
		50% {
			opacity: 0.65;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.sea *,
		.sea {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
