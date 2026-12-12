<script lang="ts">
	import { untrack } from 'svelte';
	import { moving, type CrewMember } from '$lib/fleetmembers';
	import { initials } from '$lib/fleets';

	/**
	 * Fleet's chart: This Mac → the gateway → the fleets it is in → the ships of the crew shown.
	 * Lines are coloured by how things stand (green connected, gold while a key is awaited, red
	 * when the gateway refuses this Mac) and dashed while not connected or a ship is offline;
	 * live lines carry a slow dotted flow, the gateway's compass ring turns, and a ship with a
	 * task moving has a gold halo. When one of the crew's ships reports something, a spark runs
	 * from it through its fleet and the gateway to This Mac. Before this Mac is connected, the
	 * chart shows, as a ghost, what connecting reaches; once connected it draws itself in.
	 * Hovering a ship lights it (and its tile below); clicking it opens the member.
	 */
	let {
		machine,
		gateway,
		host,
		stage,
		link,
		fleets,
		showing,
		crew,
		sharing,
		flash = new Set<string>(),
		hover = $bindable(null),
		onopen
	}: {
		machine: string;
		/** The gateway's name, or null while none is set. */
		gateway: string | null;
		host: string;
		stage: 'no-gateway' | 'not-connected' | 'waiting' | 'connected';
		/** This Mac's link to the gateway, once connected: its tone and its label. */
		link: { tone: 'ok' | 'need' | 'trouble'; label: string };
		/** The captain's team fleets, each with the line under its name. */
		fleets: { slug: string; name: string; sub: string }[];
		/** The fleet whose crew shows (its ships are drawn), or null. */
		showing: string | null;
		crew: CrewMember[];
		/** What this ship shares with its fleets, once known. */
		sharing: { on: boolean; label: string } | null;
		/** Members whose ships just reported something. */
		flash?: Set<string>;
		/** The member lit on the chart and in the crew. */
		hover?: string | null;
		onopen?: (id: string) => void;
	} = $props();

	type P = { x: number; y: number };
	type Ship = {
		id: string;
		name: string;
		ship: string | null;
		state: 'on' | 'off' | 'none';
		working: boolean;
		sub: string;
		y: number;
	};
	type Row = {
		slug: string | null;
		name: string;
		sub: string;
		ghost: boolean;
		y: number;
		ships: Ship[];
		more: number;
	};

	const on = $derived(stage === 'connected');
	const W = 760;
	const MAX = 7;
	const R = 25;
	const RG = 31;
	const mac = { x: 78 };
	const gw = { x: 290 };
	const FX = 475;
	const SX = 600;
	const fit = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

	/** The fleets down the right, each with its ships (the shown fleet's, or ghosts). */
	const rows = $derived.by(() => {
		const out: { row: Omit<Row, 'y'>; n: number }[] = [];
		if (!on) {
			const ghosts = ['g1', 'g2', 'g3'].map((id) => ({
				id,
				name: '',
				ship: null,
				state: 'none' as const,
				working: false,
				sub: '',
				y: 0
			}));
			out.push({
				row: {
					slug: null,
					name: 'Your fleets',
					sub: 'show here once connected',
					ghost: true,
					ships: ghosts,
					more: 0
				},
				n: 3
			});
		} else if (!fleets.length) {
			out.push({
				row: {
					slug: null,
					name: 'No fleets yet',
					sub: 'create one or join one',
					ghost: true,
					ships: [],
					more: 0
				},
				n: 1
			});
		} else {
			for (const f of fleets) {
				const theirs = f.slug === showing ? crew.filter((m) => !m.you) : [];
				const ships = theirs.slice(0, MAX).map((m) => {
					const s = m.ships[0];
					const n = m.current.filter(moving).length || m.tasks;
					return {
						id: m.id,
						name: m.name,
						ship: s?.name ?? null,
						state: !s ? ('none' as const) : m.online ? ('on' as const) : ('off' as const),
						working: m.online && m.current.some(moving),
						sub: !s
							? 'no ship in the fleet yet'
							: m.online
								? `${s.name} · ${n ? `${n} ${n === 1 ? 'task' : 'tasks'}` : 'idle'}`
								: `${s.name} · offline`,
						y: 0
					};
				});
				out.push({
					row: {
						slug: f.slug,
						name: f.name,
						sub: f.sub,
						ghost: false,
						ships,
						more: theirs.length - ships.length
					},
					n: Math.max(1, ships.length + (theirs.length > MAX ? 1 : 0))
				});
			}
		}
		return out;
	});

	const ROW = 46;
	const span = $derived(rows.reduce((n, r) => n + r.n, 0) - 1 + (rows.length - 1) * 0.8);
	const H = $derived(Math.max(300, Math.round(span * ROW + 150)));
	const gy = $derived(Math.round(H / 2 - 8));
	const laid = $derived.by(() => {
		let y = gy - (span * ROW) / 2;
		return rows.map(({ row, n }) => {
			const ys = Array.from({ length: n }, (_, i) => y + i * ROW);
			y += (n + 0.8) * ROW;
			return {
				...row,
				y: (ys[0] + ys[n - 1]) / 2,
				ships: row.ships.map((s, i) => ({ ...s, y: ys[i] })),
				moreY: ys[n - 1]
			};
		});
	});

	const curve = (a: P, b: P) => {
		const mx = (a.x + b.x) / 2;
		return `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`;
	};
	const macAt = $derived({ x: mac.x, y: gy });
	const gwAt = $derived({ x: gw.x, y: gy });
	const macLink = $derived(curve({ x: mac.x + R, y: gy }, { x: gw.x - RG, y: gy }));
	const fleetLink = (y: number) => curve({ x: gw.x + RG, y: gy }, { x: FX - 82, y });
	const shipLink = (fy: number, sy: number) => curve({ x: FX + 82, y: fy }, { x: SX - 16, y: sy });

	const macTone = $derived(stage === 'waiting' ? 'need' : on ? link.tone : 'ghost');

	// Connected while this page shows: the chart draws itself in.
	let arriving = $state(false);
	let was: string | null = null;
	$effect(() => {
		const now = stage;
		untrack(() => {
			if (was !== null && was !== 'connected' && now === 'connected') {
				arriving = true;
				setTimeout(() => (arriving = false), 2600);
			}
			was = now;
		});
	});

	// A ship reports something: a spark runs from it to This Mac, which pings when it lands.
	type Spark = { key: number; x: number; y: number };
	let sparks = $state<Spark[]>([]);
	let pinged = $state(new Set<string>());
	let macPing = $state(false);
	let n = 0;
	const bez = (a: P, b: P, t: number): P => {
		const mx = (a.x + b.x) / 2;
		const u = 1 - t;
		const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
		return {
			x: k[0] * a.x + k[1] * mx + k[2] * mx + k[3] * b.x,
			y: k[0] * a.y + k[1] * a.y + k[2] * b.y + k[3] * b.y
		};
	};
	/** The way from a ship to This Mac, as points: ship → fleet → gateway → This Mac. */
	function way(fy: number, sy: number): P[] {
		const legs: [P, P][] = [
			[
				{ x: SX - 16, y: sy },
				{ x: FX + 82, y: fy }
			],
			[
				{ x: FX - 82, y: fy },
				{ x: gw.x + RG, y: gy }
			],
			[
				{ x: gw.x - RG, y: gy },
				{ x: mac.x + R, y: gy }
			]
		];
		return legs.flatMap(([a, b]) => Array.from({ length: 25 }, (_, i) => bez(a, b, i / 24)));
	}
	function spark(points: P[]) {
		const key = ++n;
		const start = performance.now();
		const DUR = 1700;
		sparks = [...sparks, { key, ...points[0] }];
		const step = (t: number) => {
			const k = Math.min(1, (t - start) / DUR);
			const p = points[Math.min(points.length - 1, Math.floor(k * (points.length - 1)))];
			sparks = sparks.map((s) => (s.key === key ? { key, ...p } : s));
			if (k < 1) requestAnimationFrame(step);
			else {
				sparks = sparks.filter((s) => s.key !== key);
				macPing = true;
				setTimeout(() => (macPing = false), 1000);
			}
		};
		requestAnimationFrame(step);
	}
	$effect(() => {
		const ids = flash;
		untrack(() => {
			if (!ids.size || !on) return;
			pinged = new Set(ids);
			setTimeout(() => (pinged = new Set()), 1100);
			if (typeof requestAnimationFrame !== 'function') return;
			if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
			for (const f of laid)
				for (const s of f.ships) if (ids.has(s.id) && s.state === 'on') spark(way(f.y, s.y));
		});
	});

	const you = $derived(crew.find((m) => m.you)?.id ?? null);
	const label = $derived(
		on
			? `This Mac connects through ${gateway} to ${fleets.length ? fleets.map((f) => f.name).join(', ') : 'no fleet yet'}`
			: stage === 'no-gateway'
				? 'This Mac has no gateway yet'
				: `This Mac is ${stage === 'waiting' ? 'waiting for a pairing key from' : 'not connected to'} ${gateway}`
	);
</script>

<figure
	class="chart relative m-0 w-full min-w-0"
	aria-label={label}
	data-testid="fleet-chart"
	data-stage={stage}
>
	<svg
		viewBox="0 0 {W} {H}"
		class="relative block h-auto w-full overflow-visible font-sans"
		class:arriving
		role="group"
		aria-label="Fleet chart"
	>
		<!-- links -->
		<path
			class="ln {macTone}"
			class:pulse={stage === 'waiting'}
			d={macLink}
			pathLength={arriving ? 100 : undefined}
		/>
		{#if on && link.tone === 'ok'}<path class="fl" d={macLink} />{/if}
		{#each laid as f (f.slug ?? f.name)}
			<path
				class="ln {on && !f.ghost ? 'ok' : 'ghost'} d1"
				d={fleetLink(f.y)}
				pathLength={arriving ? 100 : undefined}
			/>
			{#if on && !f.ghost && sharing?.on}<path class="fl d1" d={fleetLink(f.y)} />{/if}
			{#each f.ships as s, i (s.id)}
				<path
					class="ln {s.state === 'on' ? 'ok' : s.state === 'off' ? 'off' : 'ghost'} d2"
					d={shipLink(f.y, s.y)}
					pathLength={arriving && s.state === 'on' ? 100 : undefined}
					style="--d: {0.9 + i * 0.08}s"
				/>
				{#if s.state === 'on'}<path class="fl rev d2" d={shipLink(f.y, s.y)} />{/if}
			{/each}
		{/each}

		<!-- labels on the links -->
		<text
			class="lk {macTone}"
			x={(mac.x + gw.x) / 2}
			y={gy - 12}
			text-anchor="middle"
			data-testid="chart-link-label"
			>{on
				? link.label
				: stage === 'waiting'
					? 'waiting for your key'
					: stage === 'no-gateway'
						? 'first, a gateway'
						: 'not connected'}</text
		>
		{#if on && laid.length && !laid[0].ghost}
			<text
				class="lk {sharing?.on ? 'ok' : ''}"
				x={FX - 80}
				y={laid[0].y + 46}
				data-testid="chart-sharing">{sharing ? sharing.label : 'sharing · …'}</text
			>
		{/if}

		<!-- the fleets and their ships -->
		{#each laid as f (f.slug ?? f.name)}
			{#each f.ships as s (s.id)}
				{#if s.state === 'none' && !s.name}
					<g class="ship ghost" transform="translate({SX},{s.y})">
						<circle class="sc" r="15" />
					</g>
				{:else}
					<g
						class="ship {s.state}"
						class:hl={hover === s.id}
						class:ping={pinged.has(s.id)}
						class:pop={arriving}
						transform="translate({SX},{s.y})"
						role="button"
						tabindex="0"
						aria-label="{s.name}: {s.sub}"
						data-chart-ship={s.id}
						data-online={s.state === 'on'}
						onclick={() => onopen?.(s.id)}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								onopen?.(s.id);
							}
						}}
						onmouseenter={() => (hover = s.id)}
						onmouseleave={() => (hover = null)}
						onfocus={() => (hover = s.id)}
						onblur={() => (hover = null)}
					>
						{#if s.working}<circle class="halo" r="15" />{/if}
						<circle class="pingr" r="15" />
						<circle class="sc" r="15" />
						<text class="si" text-anchor="middle" dominant-baseline="central"
							>{initials(s.name)}</text
						>
						<text class="sl" x="24" y="-2">{fit(s.name, 20)}</text>
						<text class="ss" x="24" y="12">{fit(s.sub, 28)}</text>
					</g>
				{/if}
			{/each}
			{#if f.ghost && f.ships.length}
				<text class="ss" x={SX + 26} y={f.ships[1]?.y + 4}>your crew’s ships show here</text>
			{/if}
			{#if f.more > 0}
				<text class="ss" x={SX - 8} y={f.moreY + 4} data-testid="chart-more"
					>+{f.more} more in the crew below</text
				>
			{/if}
			{#if f.slug && f.slug !== showing}
				<a
					href="/fleet?fleet={encodeURIComponent(f.slug)}"
					data-sveltekit-noscroll
					aria-label="Show {f.name}’s crew">{@render fleetBox(f.name, f.sub, false, f.y, f.slug)}</a
				>
			{:else}
				{@render fleetBox(f.name, f.sub, f.ghost, f.y, f.slug)}
			{/if}
		{/each}

		<!-- the gateway -->
		<g
			class="hub"
			class:lit={on}
			class:ghost={!on && stage !== 'waiting'}
			data-chart-node="gateway"
		>
			<circle class="spin" class:still={!on} cx={gwAt.x} cy={gwAt.y} r={RG + 9} />
			{#each [0, 90, 180, 270] as a (a)}
				<line
					class="tick"
					x1={gwAt.x}
					y1={gwAt.y - RG - 13}
					x2={gwAt.x}
					y2={gwAt.y - RG - 6}
					transform="rotate({a} {gwAt.x} {gwAt.y})"
				/>
			{/each}
			<circle class="ring" cx={gwAt.x} cy={gwAt.y} r={RG} />
			{#if stage === 'no-gateway'}
				<text class="q" x={gwAt.x} y={gwAt.y + 7} text-anchor="middle">?</text>
			{:else}
				<g class="ic">
					<circle cx={gwAt.x} cy={gwAt.y} r="9" />
					<circle cx={gwAt.x} cy={gwAt.y} r="3" />
					<path
						d="M{gwAt.x} {gwAt.y - 15}v6M{gwAt.x} {gwAt.y + 9}v6M{gwAt.x - 15} {gwAt.y}h6M{gwAt.x +
							9} {gwAt.y}h6"
					/>
				</g>
			{/if}
			<text class="nl" x={gwAt.x} y={gwAt.y + RG + 24} text-anchor="middle"
				>{fit(gateway ?? 'No gateway', 22)}</text
			>
			<text class="ns" x={gwAt.x} y={gwAt.y + RG + 38} text-anchor="middle"
				>{on
					? `gateway · ${fit(host, 24)}`
					: stage === 'waiting'
						? 'waiting for your key'
						: stage === 'no-gateway'
							? 'choose one below'
							: 'gateway · not connected'}</text
			>
		</g>

		<!-- This Mac -->
		<g class="node lit" class:hl={!!you && hover === you} data-chart-node="mac">
			<circle class="pingr" class:go={macPing} cx={macAt.x} cy={macAt.y} r={R} />
			<circle class="ring" cx={macAt.x} cy={macAt.y} r={R} />
			<g class="ic">
				<rect x={macAt.x - 12} y={macAt.y - 10} width="24" height="15" rx="2" />
				<path d="M{macAt.x - 16} {macAt.y + 9}h32" />
			</g>
			<text class="nl" x={macAt.x} y={macAt.y + R + 20} text-anchor="middle">This Mac</text>
			<text class="ns" x={macAt.x} y={macAt.y + R + 34} text-anchor="middle"
				>{fit(machine, 22)}{on ? ' · you' : ''}</text
			>
		</g>

		{#each sparks as s (s.key)}
			<circle class="spark" cx={s.x} cy={s.y} r="3.5" />
		{/each}
	</svg>
</figure>

{#snippet fleetBox(name: string, sub: string, ghost: boolean, y: number, slug: string | null)}
	<g
		class="fleet"
		class:ghost
		class:sel={!!slug && slug === showing}
		class:pop={arriving}
		transform="translate({FX},{y})"
		data-chart-fleet={slug}
	>
		<rect x="-82" y="-25" width="164" height="50" rx="11" />
		{#if ghost}
			<text class="fn" x="0" y="-2" text-anchor="middle">{name}</text>
			<text class="fs" x="0" y="14" text-anchor="middle">{sub}</text>
		{:else}
			<circle cx="-64" cy="-6" r="4" class="fdot" />
			<text class="fn" x="-53" y="-2">{fit(name, 19)}</text>
			<text class="fs" x="-53" y="14">{fit(sub, 25)}</text>
		{/if}
	</g>
{/snippet}

<style>
	.chart::before {
		content: '';
		position: absolute;
		inset: -0.5rem;
		pointer-events: none;
		background-image:
			linear-gradient(color-mix(in oklab, var(--input) 40%, transparent) 1px, transparent 1px),
			linear-gradient(
				90deg,
				color-mix(in oklab, var(--input) 40%, transparent) 1px,
				transparent 1px
			);
		background-size: 24px 24px;
		mask-image: radial-gradient(ellipse at 45% 50%, #000 25%, transparent 75%);
		opacity: 0.55;
	}
	.ln {
		fill: none;
		stroke-width: 1.6;
		stroke-linecap: round;
	}
	.ln.ok {
		stroke: color-mix(in oklab, var(--success) 60%, var(--card));
	}
	.ln.need {
		stroke: color-mix(in oklab, var(--gold) 65%, var(--card));
		stroke-dasharray: 5 5;
	}
	.ln.trouble {
		stroke: color-mix(in oklab, var(--danger) 65%, var(--card));
		stroke-dasharray: 5 5;
	}
	.ln.off {
		stroke: var(--input);
		stroke-dasharray: 4 6;
	}
	.ln.ghost {
		stroke: var(--input);
		stroke-dasharray: 3 7;
	}
	.pulse {
		animation: pulse 2s ease-in-out infinite;
	}
	.fl {
		fill: none;
		stroke: var(--success);
		stroke-width: 2.2;
		stroke-linecap: round;
		stroke-dasharray: 1.5 13;
		animation: flow 2.8s linear infinite;
		pointer-events: none;
	}
	.fl.rev {
		animation-direction: reverse;
	}
	.lk {
		font-family: var(--font-mono, ui-monospace, monospace);
		font-size: 9.5px;
		font-weight: 500;
		letter-spacing: 0.14em;
		text-transform: uppercase;
		fill: var(--muted-foreground);
		paint-order: stroke;
		stroke: var(--card);
		stroke-width: 5px;
		stroke-linejoin: round;
	}
	.lk.ok {
		fill: var(--success);
	}
	.lk.need {
		fill: var(--gold);
	}
	.lk.trouble {
		fill: var(--danger);
	}
	.nl {
		font-size: 12.5px;
		font-weight: 500;
		fill: var(--foreground);
	}
	.ns,
	.ss {
		font-size: 10.5px;
		fill: var(--muted-foreground);
	}
	.ring {
		fill: color-mix(in oklab, var(--muted) 70%, var(--card));
		stroke: var(--input);
		stroke-width: 1.4;
		transition: stroke 0.2s;
	}
	.lit .ring {
		stroke: color-mix(in oklab, var(--success) 65%, var(--card));
	}
	.ghost .ring {
		fill: transparent;
		stroke-dasharray: 3 4;
	}
	.ic {
		fill: none;
		stroke: var(--foreground);
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.ghost .ic {
		stroke: var(--muted-foreground);
	}
	.q {
		font-size: 20px;
		fill: var(--muted-foreground);
	}
	.hub .nl {
		fill: var(--foreground);
	}
	.ghost .nl {
		fill: var(--muted-foreground);
	}
	.spin {
		fill: none;
		stroke: color-mix(in oklab, var(--success) 40%, transparent);
		stroke-width: 1;
		stroke-dasharray: 2 5;
		transform-box: fill-box;
		transform-origin: center;
		animation: spin 60s linear infinite;
	}
	.spin.still {
		stroke: var(--input);
		animation: none;
	}
	.tick {
		stroke: color-mix(in oklab, var(--gold) 60%, transparent);
		stroke-width: 1.2;
	}
	.ghost .tick {
		stroke: var(--input);
	}
	.node.hl .ring {
		stroke: var(--gold);
		stroke-width: 2.2;
	}
	.fleet rect {
		fill: color-mix(in oklab, var(--muted) 70%, var(--card));
		stroke: var(--input);
		stroke-width: 1.3;
		transition: stroke 0.2s;
	}
	.fleet.sel rect {
		stroke: color-mix(in oklab, var(--gold) 60%, var(--card));
	}
	a:hover .fleet rect,
	a:focus-visible .fleet rect {
		stroke: var(--gold);
	}
	.fleet .fn {
		font-size: 13px;
		font-weight: 600;
		fill: var(--foreground);
	}
	.fleet .fs {
		font-size: 10.5px;
		fill: var(--muted-foreground);
	}
	.fdot {
		fill: var(--success);
	}
	.fleet.ghost rect {
		fill: transparent;
		stroke-dasharray: 4 5;
	}
	.fleet.ghost .fn {
		fill: var(--muted-foreground);
		font-weight: 500;
	}
	.ship {
		cursor: pointer;
		outline: none;
	}
	.ship .sc {
		stroke-width: 1.6;
		fill: color-mix(in oklab, var(--success) 14%, var(--card));
		stroke: color-mix(in oklab, var(--success) 75%, var(--card));
		transition: stroke 0.2s;
	}
	.ship.off .sc,
	.ship.none .sc {
		fill: var(--muted);
		stroke: var(--input);
	}
	.ship.none .sc,
	.ship.ghost .sc {
		stroke-dasharray: 3 4;
	}
	.ship.ghost .sc {
		fill: transparent;
		stroke: var(--input);
	}
	.ship .si {
		font-size: 10.5px;
		font-weight: 600;
		fill: var(--foreground);
	}
	.ship.off .si,
	.ship.none .si,
	.ship.off .sl,
	.ship.none .sl {
		fill: var(--muted-foreground);
	}
	.ship .sl {
		font-size: 12px;
		font-weight: 500;
		fill: var(--foreground);
	}
	.ship.hl .sc,
	.ship:focus-visible .sc {
		stroke: var(--gold);
		stroke-width: 2.2;
	}
	.ship.hl .sl {
		fill: var(--gold);
	}
	.halo {
		fill: none;
		stroke: color-mix(in oklab, var(--gold) 60%, transparent);
		stroke-width: 1.2;
		transform-box: fill-box;
		transform-origin: center;
		animation: halo 3.2s ease-out infinite;
		opacity: 0;
	}
	.pingr {
		fill: none;
		stroke: var(--gold);
		stroke-width: 2;
		opacity: 0;
		transform-box: fill-box;
		transform-origin: center;
	}
	.ship.ping .pingr,
	.pingr.go {
		animation: ping 1s ease-out;
	}
	.spark {
		fill: var(--gold);
		filter: drop-shadow(0 0 5px color-mix(in oklab, var(--gold) 90%, transparent));
		pointer-events: none;
	}
	/* Connected while the page shows: the lines trace out from This Mac, then the ships appear. */
	.arriving .ln.ok {
		stroke-dasharray: 100;
		stroke-dashoffset: 100;
		animation: draw 1s ease forwards;
	}
	.arriving .ln.d1 {
		animation-delay: 0.45s;
	}
	.arriving .ln.d2 {
		animation-delay: var(--d, 0.9s);
	}
	.arriving .fl {
		opacity: 0;
		animation:
			appear 0.5s ease 1.6s forwards,
			flow 2.8s linear infinite;
	}
	.pop {
		opacity: 0;
		animation: appear 0.55s ease 1.1s forwards;
	}
	@keyframes flow {
		to {
			stroke-dashoffset: -29;
		}
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@keyframes halo {
		0% {
			transform: scale(1);
			opacity: 0.7;
		}
		80%,
		100% {
			transform: scale(1.9);
			opacity: 0;
		}
	}
	@keyframes ping {
		0% {
			transform: scale(1);
			opacity: 0.9;
		}
		100% {
			transform: scale(2.6);
			opacity: 0;
		}
	}
	@keyframes pulse {
		50% {
			opacity: 0.45;
		}
	}
	@keyframes draw {
		to {
			stroke-dashoffset: 0;
		}
	}
	@keyframes appear {
		to {
			opacity: 1;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.fl,
		.spin,
		.halo,
		.pulse,
		.pingr {
			animation: none;
		}
		.arriving .ln.ok,
		.pop,
		.arriving .fl {
			animation: none;
			opacity: 1;
			stroke-dashoffset: 0;
		}
	}
</style>
