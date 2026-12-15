<script lang="ts">
	import { page } from '$app/state';
	import { Square, Users } from '@lucide/svelte';
	import { fleetFeedback, type FeedbackTask } from '$lib/client/fleetfeedback.svelte';
	import { reviewLive } from '$lib/fleetreview';

	/**
	 * Under a live preview while it is out for fleet feedback (lib/fleetreview.ts):
	 * the fleet, who is asked and where each is, when it ends, **Manage** and **Stop
	 * sharing** (which asks first). Waiting for the captain's passkey, it says so
	 * with the way to give it. Once verdicts come back, how many, to look at in
	 * Manage. Nothing shows while nothing is shared.
	 */
	let { task }: { task: FeedbackTask } = $props();

	const token = $derived((page.data.sessionToken as string) ?? '');
	const r = $derived(fleetFeedback.current(task.id));
	let asking = $state(false);
	let busy = $state(false);

	const at = (iso: string) =>
		new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
	const manage = () => (fleetFeedback.sheet = { kind: 'manage', task });

	async function stop() {
		if (!r) return;
		busy = true;
		await fleetFeedback.act(r.id, token, { action: 'stop' });
		busy = false;
		asking = false;
	}
</script>

{#if r}
	{@const asked = r.reviewers.filter((x) => x.state !== 'removed')}
	{@const looking = asked.filter((x) => x.state === 'opened')}
	{@const sent = r.verdicts.filter((v) => !v.passedAt)}
	<div
		class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-teal/5 px-3 py-1.5 text-xs"
		role="status"
		data-fleet-feedback-strip={r.state}
	>
		{#if r.state === 'pending'}
			<span class="size-2 shrink-0 rounded-full bg-gold" aria-hidden="true"></span>
			<span><b>Waiting for your passkey</b> on Fleetyard before {r.fleet.name} hears of it.</span>
			{#if r.confirm}
				<a class="text-sea hover:underline" href={r.confirm} target="_blank" rel="noopener"
					>Confirm it ↗</a
				>
			{/if}
		{:else if reviewLive(r)}
			<span class="size-2 shrink-0 animate-pulse rounded-full bg-teal" aria-hidden="true"></span>
			<span class="inline-flex items-center gap-1"
				><Users class="size-3.5 text-teal" aria-hidden="true" /><b>Out for fleet feedback</b> on
				{r.fleet.name}</span
			>
			<span class="text-muted-foreground"
				>{asked.length} asked{looking.length
					? ` · ${looking.map((x) => x.name.split(' ')[0]).join(', ')} looking now`
					: ''}{r.verdicts.length
					? ` · ${r.verdicts.length} verdict${r.verdicts.length === 1 ? '' : 's'} back`
					: ''} · ends {at(r.expiresAt)}</span
			>
		{/if}
		<span class="flex-1"></span>
		{#if sent.length}
			<button
				type="button"
				class="h-6 cursor-pointer rounded-md bg-primary px-2 font-semibold text-primary-foreground hover:bg-primary/85"
				onclick={manage}>{sent.length} to pass on</button
			>
		{/if}
		<button
			type="button"
			class="h-6 cursor-pointer rounded-md border bg-card px-2 hover:bg-muted"
			onclick={manage}
			data-fleet-feedback-manage>Manage</button
		>
		{#if asking}
			<span class="inline-flex items-center gap-1.5">
				Stop sharing now?
				<button
					type="button"
					class="h-6 cursor-pointer rounded-md bg-danger px-2 font-semibold text-white hover:bg-danger/90 disabled:opacity-50"
					disabled={busy}
					onclick={stop}>Stop</button
				>
				<button
					type="button"
					class="h-6 cursor-pointer rounded-md px-2 hover:bg-muted"
					onclick={() => (asking = false)}>Keep</button
				>
			</span>
		{:else}
			<button
				type="button"
				class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-danger/40 px-2 text-danger hover:bg-danger/5"
				onclick={() => (asking = true)}
				><Square class="size-3" aria-hidden="true" />Stop sharing</button
			>
		{/if}
	</div>
{/if}
