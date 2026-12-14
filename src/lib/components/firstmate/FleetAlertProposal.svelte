<script lang="ts" module>
	import type { NotifyRule } from '$lib/notifications';
	/** The captain's alerts, read once per page for whether a proposal is kept already. */
	let rules: Promise<NotifyRule[]> | null = null;
	const keptRules = () =>
		(rules ??= fetch('/api/fleet/alerts')
			.then((r) => (r.ok ? r.json() : { rules: [] }))
			.then((v: { rules?: NotifyRule[] }) => v.rules ?? [])
			.catch(() => []));
</script>

<script lang="ts">
	/**
	 * A Fleet alert Firstmate drew up from the captain's plain words (a `fleet-alert` block
	 * at the end of its reply, lib/notifications.ts): what it will do, in words and as its
	 * parts, with **Keep this alert**. Kept, it is listed in Fleet → Alerts, where it can be
	 * changed, switched off or deleted.
	 */
	import { BellPlus, CircleCheck } from '@lucide/svelte';
	import { keepRule } from '$lib/client/notifications.svelte';
	import {
		eventName,
		KIND_WORDS,
		SEND_WORDS,
		sameRule,
		toWords,
		type RuleDraft
	} from '$lib/notifications';

	let {
		alert,
		kept = false,
		token = ''
	}: { alert: RuleDraft; kept?: boolean; token?: string } = $props();

	let busy = $state(false);
	let done = $state(false);
	$effect(() => {
		void keptRules().then((list) => {
			if (list.some((r) => sameRule(r, alert))) done = true;
		});
	});
	let error = $state<string | null>(null);
	async function keep() {
		if (busy) return;
		busy = true;
		error = null;
		const r = await keepRule({ ...alert, made: { via: 'chat' } }, token);
		busy = false;
		if (r.ok) done = true;
		else error = r.error;
	}
	const rows = $derived([
		[
			'When',
			alert.on === 'ship.task.step' && alert.match
				? `A task reaches ${alert.match}`
				: eventName(alert.on)
		],
		['On', alert.projects?.join(', ') || 'Any project'],
		['Tell', toWords(alert.to)],
		['As', KIND_WORDS[alert.as].name],
		['Send', SEND_WORDS[alert.send]]
	]);
</script>

<div
	class="w-full max-w-[min(100%,40rem)] rounded-lg border border-l-[3px] bg-card px-4 py-3 {kept ||
	done
		? 'border-l-success/70'
		: 'border-l-brass'}"
	data-fleet-alert={kept || done ? 'kept' : 'open'}
>
	<p class="flex items-center gap-1.5 text-sm font-medium">
		<BellPlus class="size-4 text-brass" aria-hidden="true" />Fleet alert: {alert.name}
	</p>
	<dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
		{#each rows as [k, v] (k)}
			<dt class="mono-label self-center">{k}</dt>
			<dd>{v}</dd>
		{/each}
	</dl>
	<div class="mt-2.5 flex flex-wrap items-center gap-2">
		{#if kept || done}
			<p class="flex items-center gap-1.5 text-xs font-medium text-teal">
				<CircleCheck class="size-3.5" aria-hidden="true" />Kept.
				<a href="/fleet/alerts" class="text-sea hover:underline">Fleet alerts</a>
			</p>
		{:else}
			<button
				type="button"
				class="flex min-h-9 cursor-pointer items-center rounded-md bg-foreground px-3 text-xs font-medium text-background disabled:opacity-60 max-md:min-h-11"
				disabled={busy}
				data-fleet-alert-keep
				onclick={keep}>Keep this alert</button
			>
			<a
				href="/fleet/alerts"
				class="text-xs text-muted-foreground hover:text-foreground hover:underline"
				>See your alerts</a
			>
		{/if}
	</div>
	{#if error}<p class="mt-1.5 text-xs text-danger" role="alert">{error}</p>{/if}
</div>
