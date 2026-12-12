<script lang="ts">
	/**
	 * Where this Mac connects, drawn: This Mac → the gateway, dashed until it is connected
	 * (amber while a pairing key is awaited, a "?" while no gateway is set), and once
	 * connected, on to the fleets it is in, or a dashed "No fleets yet".
	 */
	let {
		machine,
		gateway,
		stage,
		fleets = []
	}: {
		machine: string;
		/** The gateway's name, or null while none is set. */
		gateway: string | null;
		stage: 'no-gateway' | 'not-connected' | 'waiting' | 'connected';
		fleets?: { name: string; sub: string }[];
	} = $props();

	const fit = (s: string, n = 26) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
	const shown = $derived(fleets.slice(0, 3));
	/** Each fleet's box centre, spread down the right-hand side. */
	const ys = $derived(shown.length === 1 ? [100] : shown.length === 2 ? [55, 145] : [35, 100, 165]);
	const SUB = {
		'no-gateway': 'choose one below',
		'not-connected': 'not connected',
		waiting: 'waiting for your key'
	} as const;
</script>

<figure
	class="m-0 rounded-xl border bg-card px-2.5 pt-5 pb-2"
	aria-label={stage === 'connected'
		? `This Mac connects through ${gateway} to ${fleets.length ? fleets.map((f) => f.name).join(', ') : 'no fleet yet'}`
		: stage === 'no-gateway'
			? 'This Mac has no gateway yet'
			: `This Mac is ${stage === 'waiting' ? 'waiting for a pairing key from' : 'not connected to'} ${gateway}`}
	data-testid="membership-map"
	data-stage={stage}
>
	{#if stage === 'connected'}
		<svg viewBox="0 0 640 200" class="block h-auto w-full font-sans" aria-hidden="true">
			<g stroke-width="1.6" fill="none">
				<path
					d="M120 100H250"
					style="stroke: color-mix(in oklab, var(--success) 50%, var(--card))"
				/>
				{#if shown.length}
					{#each ys as y, i (i)}
						<path
							d={y === 100 ? 'M310 100H430' : `M310 100H360C385 100 385 ${y} 410 ${y}H430`}
							style="stroke: color-mix(in oklab, var(--success) 50%, var(--card))"
						/>
					{/each}
				{:else}
					<path d="M310 100H430" stroke-dasharray="4 4" style="stroke: var(--input)" />
				{/if}
			</g>
			{@render nodes(100, 280)}
			<text
				x="90"
				y="148"
				text-anchor="middle"
				font-size="13.5"
				font-weight="500"
				style="fill: var(--foreground)">This Mac</text
			>
			<text
				x="90"
				y="165"
				text-anchor="middle"
				font-size="11.5"
				style="fill: var(--muted-foreground)">{fit(machine, 24)}</text
			>
			<text
				x="280"
				y="148"
				text-anchor="middle"
				font-size="13.5"
				font-weight="500"
				style="fill: var(--foreground)">{fit(gateway ?? '', 24)}</text
			>
			<text
				x="280"
				y="165"
				text-anchor="middle"
				font-size="11.5"
				style="fill: var(--muted-foreground)">Gateway</text
			>
			{#if shown.length}
				{#each shown as f, i (i)}
					<rect
						x="430"
						y={ys[i] - 23}
						width="200"
						height="46"
						rx="9"
						stroke-width="1.4"
						style="fill: var(--muted); stroke: var(--input)"
					/>
					<circle cx="448" cy={ys[i]} r="4" style="fill: var(--success)" />
					<text
						x="460"
						y={ys[i] - 4}
						font-size="13"
						font-weight="600"
						style="fill: var(--foreground)">{fit(f.name, 22)}</text
					>
					<text x="460" y={ys[i] + 12} font-size="11" style="fill: var(--muted-foreground)"
						>{fit(f.sub, 28)}</text
					>
				{/each}
			{:else}
				<rect
					x="430"
					y="77"
					width="200"
					height="46"
					rx="9"
					stroke-width="1.4"
					stroke-dasharray="4 4"
					style="fill: var(--card); stroke: var(--input)"
				/>
				<text x="448" y="96" font-size="13" font-weight="600" style="fill: var(--muted-foreground)"
					>No fleets yet</text
				>
				<text x="448" y="112" font-size="11" style="fill: var(--muted-foreground)"
					>create one or join one</text
				>
			{/if}
		</svg>
	{:else}
		<svg
			viewBox="0 0 640 150"
			class="mx-auto block h-auto max-h-40 w-full font-sans"
			aria-hidden="true"
		>
			<path
				d="M318 55H500"
				stroke-width="1.6"
				stroke-dasharray="4 4"
				class={stage === 'waiting' ? 'animate-pulse' : ''}
				style="stroke: {stage === 'waiting'
					? 'color-mix(in oklab, var(--gold) 60%, var(--card))'
					: 'var(--input)'}"
			/>
			<g stroke-width="1.4" style="fill: var(--card); stroke: var(--input)">
				<circle cx="290" cy="55" r="28" />
				<circle
					cx="530"
					cy="55"
					r="28"
					stroke-dasharray={stage === 'waiting' ? undefined : '3 3'}
					style={stage === 'waiting'
						? 'stroke: color-mix(in oklab, var(--gold) 55%, var(--card))'
						: ''}
				/>
			</g>
			<g stroke-width="1.5" fill="none" stroke-linecap="round" style="stroke: var(--foreground)">
				<rect x="278" y="45" width="24" height="15" rx="2" />
				<path d="M274 64h32" />
				{#if stage !== 'no-gateway'}
					<g
						style="stroke: {stage === 'waiting' ? 'var(--foreground)' : 'var(--muted-foreground)'}"
					>
						<circle cx="530" cy="55" r="9" />
						<circle cx="530" cy="55" r="3" />
					</g>
				{/if}
			</g>
			{#if stage === 'no-gateway'}
				<text
					x="530"
					y="62"
					text-anchor="middle"
					font-size="20"
					style="fill: var(--muted-foreground)">?</text
				>
			{/if}
			<text
				x="290"
				y="104"
				text-anchor="middle"
				font-size="13.5"
				font-weight="500"
				style="fill: var(--foreground)">This Mac</text
			>
			<text
				x="290"
				y="121"
				text-anchor="middle"
				font-size="11.5"
				style="fill: var(--muted-foreground)">{fit(machine, 24)}</text
			>
			<text
				x="530"
				y="104"
				text-anchor="middle"
				font-size="13.5"
				font-weight="500"
				style="fill: var(--foreground)">{fit(gateway ?? 'No gateway', 24)}</text
			>
			<text
				x="530"
				y="121"
				text-anchor="middle"
				font-size="11.5"
				style="fill: {stage === 'waiting' ? 'var(--gold)' : 'var(--muted-foreground)'}"
				>{SUB[stage]}</text
			>
			{#if stage !== 'waiting'}
				<text
					x="100"
					y="62"
					text-anchor="middle"
					font-size="12"
					style="fill: var(--muted-foreground)"
					>{stage === 'no-gateway' ? 'First, a gateway →' : 'One step to connect →'}</text
				>
			{/if}
		</svg>
	{/if}
</figure>

{#snippet nodes(y: number, gx: number)}
	<g stroke-width="1.4" style="fill: var(--card); stroke: var(--input)">
		<circle cx="90" cy={y} r="28" />
		<circle cx={gx} cy={y} r="28" />
	</g>
	<g stroke-width="1.5" fill="none" stroke-linecap="round" style="stroke: var(--foreground)">
		<rect x="78" y={y - 10} width="24" height="15" rx="2" />
		<path d="M74 {y + 9}h32" />
		<circle cx={gx} cy={y} r="9" />
		<circle cx={gx} cy={y} r="3" />
		<path d="M{gx} {y - 15}v6M{gx} {y + 9}v6M{gx - 15} {y}h6M{gx + 9} {y}h6" />
	</g>
{/snippet}
