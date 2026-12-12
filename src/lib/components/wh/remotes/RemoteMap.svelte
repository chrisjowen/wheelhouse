<script lang="ts">
	/**
	 * How a browser reaches this ship, drawn: Browser → the gateway → This Mac, joined by teal
	 * lines with a slow flow while remote control is on, dashed ones with a pause mark while it
	 * is paused or off, and all of it a dashed ghost before this Mac is connected.
	 */
	let {
		gateway,
		machine,
		on,
		ghost = false
	}: {
		/** The gateway's name (Fleetyard) or host. */
		gateway: string;
		/** This machine's name, or null before it is paired. */
		machine: string | null;
		on: boolean;
		/** This Mac is not connected yet: the way is only a promise. */
		ghost?: boolean;
	} = $props();

	const fit = (s: string) => (s.length > 16 ? `${s.slice(0, 15)}…` : s);
	const XS = [50, 180, 310];
	const LEGS = ['M74 40H156', 'M204 40H286'];
</script>

<figure
	class="map m-0 rounded-xl border bg-card px-2 pt-3.5 pb-1.5"
	class:ghost
	class:live={on && !ghost}
	aria-label="Browser connects through {gateway} to this Mac"
	data-testid="remotes-map"
	data-off={on ? undefined : 'true'}
>
	<svg
		viewBox="0 0 360 115"
		class="mx-auto block h-auto w-full max-w-[26rem]"
		role="img"
		aria-hidden="true"
	>
		{#each LEGS as d (d)}
			<path class="ln" {d} />
			{#if on && !ghost}<path class="fl" {d} />{/if}
		{/each}
		{#if !on && !ghost && machine}
			{#each [115, 245] as x (x)}
				<g transform="translate({x},40)" data-testid="remotes-map-paused">
					<rect class="badge" x="-9" y="-9" width="18" height="18" rx="5" />
					<path class="bars" d="M-2.5 -4v8M2.5 -4v8" />
				</g>
			{/each}
		{/if}
		{#each XS as x, i (x)}
			<circle
				class="ring"
				class:dash={ghost || (i === 2 && !machine)}
				class:lit={on && !ghost}
				cx={x}
				cy="40"
				r="24"
			/>
		{/each}
		<g class="ic">
			<rect x="39" y="31" width="22" height="18" rx="2" />
			<path d="M39 36h22" />
			<circle cx="180" cy="40" r="8" />
			<circle cx="180" cy="40" r="2.5" />
			<path d="M180 27v5M180 48v5M167 40h5M188 40h5" />
			<rect x="300" y="33" width="20" height="13" rx="2" />
			<path d="M296 50h28" />
		</g>
		<g class="font-sans" text-anchor="middle">
			<text class="nl" x="50" y="86">Browser</text>
			<text class="ns" x="50" y="104">you, anywhere</text>
			<text class="nl" x="180" y="86">{fit(gateway)}</text>
			<text class="ns" x="180" y="104">gateway</text>
			<text class="nl" x="310" y="86">This Mac</text>
			<text class="ns" x="310" y="104">{fit(machine ?? 'Not paired yet')}</text>
		</g>
	</svg>
</figure>

<style>
	.ln {
		fill: none;
		stroke-width: 1.6;
		stroke: var(--input);
		stroke-dasharray: 5 5;
	}
	.live .ln {
		stroke: color-mix(in oklab, var(--teal) 65%, var(--card));
		stroke-dasharray: none;
	}
	.ghost .ln {
		stroke-dasharray: 3 7;
	}
	.fl {
		fill: none;
		stroke: var(--teal);
		stroke-width: 2.2;
		stroke-linecap: round;
		stroke-dasharray: 1.5 13;
		animation: flow 2.8s linear infinite;
	}
	.badge {
		fill: var(--card);
		stroke: var(--input);
	}
	.bars {
		stroke: var(--muted-foreground);
		stroke-width: 1.6;
	}
	.ring {
		fill: color-mix(in oklab, var(--muted) 70%, var(--card));
		stroke: var(--input);
		stroke-width: 1.4;
	}
	.ring.lit {
		stroke: color-mix(in oklab, var(--teal) 70%, var(--card));
	}
	.ring.dash {
		fill: transparent;
		stroke-dasharray: 3 3;
	}
	.ic {
		fill: none;
		stroke: var(--foreground);
		stroke-width: 1.5;
		stroke-linecap: round;
	}
	.ghost .ic {
		stroke: var(--muted-foreground);
	}
	.nl {
		font-size: 14px;
		font-weight: 500;
		fill: var(--foreground);
	}
	.ghost .nl {
		fill: var(--muted-foreground);
	}
	.ns {
		font-size: 12px;
		fill: var(--muted-foreground);
	}
	@keyframes flow {
		to {
			stroke-dashoffset: -29;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.fl {
			animation: none;
		}
	}
</style>
