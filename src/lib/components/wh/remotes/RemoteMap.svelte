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

	const fit = (s: string) => (s.length > 16 ? `${s.slice(0, 15)}…` : s);
</script>

<figure
	class="m-0 rounded-xl border bg-card px-2 pt-3.5 pb-1.5"
	aria-label="Browser connects through {gateway} to this Mac"
	data-testid="remotes-map"
	data-off={on ? undefined : 'true'}
>
	<svg viewBox="0 0 360 115" class="block h-auto w-full" role="img" aria-hidden="true">
		<g
			stroke-width="1.6"
			style="stroke: {on ? 'color-mix(in oklab, var(--success) 50%, var(--card))' : 'var(--input)'}"
			stroke-dasharray={on ? undefined : '4 4'}
		>
			<path d="M74 40H156" />
			<path d="M204 40H286" />
		</g>
		<g stroke-width="1.4" style="fill: var(--card); stroke: var(--input)">
			<circle cx="50" cy="40" r="24" />
			<circle cx="180" cy="40" r="24" />
			<circle cx="310" cy="40" r="24" stroke-dasharray={machine ? undefined : '3 3'} />
		</g>
		<g
			stroke-width="1.5"
			fill="none"
			stroke-linecap="round"
			style="stroke: {machine ? 'var(--foreground)' : 'var(--muted-foreground)'}"
		>
			<rect x="39" y="31" width="22" height="18" rx="2" style="stroke: var(--foreground)" />
			<path d="M39 36h22" style="stroke: var(--foreground)" />
			<g style="stroke: var(--foreground)">
				<circle cx="180" cy="40" r="8" />
				<circle cx="180" cy="40" r="2.5" />
				<path d="M180 27v5M180 48v5M167 40h5M188 40h5" />
			</g>
			<rect x="300" y="33" width="20" height="13" rx="2" />
			<path d="M296 50h28" />
		</g>
		<g class="font-sans" text-anchor="middle">
			<text x="50" y="86" font-size="14" font-weight="500" style="fill: var(--foreground)"
				>Browser</text
			>
			<text x="50" y="104" font-size="12" style="fill: var(--muted-foreground)">You</text>
			<text x="180" y="86" font-size="14" font-weight="500" style="fill: var(--foreground)"
				>{fit(gateway)}</text
			>
			<text x="180" y="104" font-size="12" style="fill: var(--muted-foreground)">Gateway</text>
			<text x="310" y="86" font-size="14" font-weight="500" style="fill: var(--foreground)"
				>This Mac</text
			>
			<text x="310" y="104" font-size="12" style="fill: var(--muted-foreground)"
				>{fit(machine ?? 'Not paired yet')}</text
			>
		</g>
	</svg>
</figure>
