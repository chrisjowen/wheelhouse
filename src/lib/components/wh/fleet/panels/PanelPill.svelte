<script lang="ts">
	import type { PanelTone } from '$lib/fleetpanels';

	/** A state in a pill: on, waiting on the captain (amber), quiet, or in trouble. */
	let { tone, text, testid }: { tone: PanelTone; text: string; testid?: string } = $props();

	const LOOK: Record<PanelTone, string> = {
		ok: 'border-success/35 bg-success/10 text-success',
		need: 'border-gold/55 bg-gold/10 text-gold',
		idle: 'border-hair text-muted-foreground',
		trouble: 'border-danger/40 bg-danger/10 text-danger'
	};
	const DOT: Record<PanelTone, string> = {
		ok: 'bg-success',
		need: 'bg-gold',
		idle: 'bg-muted-foreground',
		trouble: 'bg-danger'
	};
</script>

<span
	class="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap {LOOK[
		tone
	]}"
	data-tone={tone}
	data-testid={testid}
	><span class="size-1.5 rounded-full {DOT[tone]}" aria-hidden="true"></span>{text}</span
>
