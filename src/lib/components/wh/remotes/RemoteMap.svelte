<script lang="ts">
	/**
	 * How a browser reaches this ship, drawn: Browser → the gateway → This Mac, joined by
	 * solid lines while remote access is on and dashed ones while it is paused or off.
	 */
	let {
		gateway,
		machine,
		on
	}: {
		/** The gateway's name (Fleetyard) or host. */
		gateway: string;
		/** This machine's name, or null before it is paired. */
		machine: string | null;
		on: boolean;
	} = $props();

	const fit = (s: string) => (s.length > 26 ? `${s.slice(0, 25)}…` : s);
</script>

<figure
	class="m-0 rounded-xl border bg-card px-2.5 pt-5 pb-2"
	aria-label="Browser connects through {gateway} to this Mac"
	data-testid="remotes-map"
	data-off={on ? undefined : 'true'}
>
	<svg viewBox="0 0 640 150" class="block h-auto w-full" role="img" aria-hidden="true">
		<g
			stroke-width="1.6"
			style="stroke: {on ? 'color-mix(in oklab, var(--success) 50%, var(--card))' : 'var(--input)'}"
			stroke-dasharray={on ? undefined : '4 4'}
		>
			<path d="M108 55H290" />
			<path d="M350 55H532" />
		</g>
		<g stroke-width="1.4" style="fill: var(--card); stroke: var(--input)">
			<circle cx="80" cy="55" r="28" />
			<circle cx="320" cy="55" r="28" />
			<circle cx="560" cy="55" r="28" stroke-dasharray={machine ? undefined : '3 3'} />
		</g>
		<g
			stroke-width="1.5"
			fill="none"
			stroke-linecap="round"
			style="stroke: {machine ? 'var(--foreground)' : 'var(--muted-foreground)'}"
		>
			<rect x="67" y="44" width="26" height="21" rx="2" style="stroke: var(--foreground)" />
			<path d="M67 50h26" style="stroke: var(--foreground)" />
			<g style="stroke: var(--foreground)">
				<circle cx="320" cy="55" r="9" />
				<circle cx="320" cy="55" r="3" />
				<path d="M320 40v6M320 64v6M305 55h6M329 55h6" />
			</g>
			<rect x="548" y="45" width="24" height="15" rx="2" />
			<path d="M544 64h32" />
		</g>
		<g class="font-sans" text-anchor="middle">
			<text x="80" y="104" font-size="13.5" font-weight="500" style="fill: var(--foreground)"
				>Browser</text
			>
			<text x="80" y="121" font-size="11.5" style="fill: var(--muted-foreground)">You</text>
			<text x="320" y="104" font-size="13.5" font-weight="500" style="fill: var(--foreground)"
				>{fit(gateway)}</text
			>
			<text x="320" y="121" font-size="11.5" style="fill: var(--muted-foreground)">Gateway</text>
			<text x="560" y="104" font-size="13.5" font-weight="500" style="fill: var(--foreground)"
				>This Mac</text
			>
			<text x="560" y="121" font-size="11.5" style="fill: var(--muted-foreground)"
				>{fit(machine ?? 'Not paired yet')}</text
			>
		</g>
	</svg>
</figure>
