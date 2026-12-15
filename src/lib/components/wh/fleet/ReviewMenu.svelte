<script lang="ts">
	import { page } from '$app/state';
	import { ChevronDown, Copy, Mic, Users } from '@lucide/svelte';
	import { fleetFeedback, type FeedbackTask } from '$lib/client/fleetfeedback.svelte';
	import { reviewLive } from '$lib/fleetreview';

	/**
	 * Review ▾ on a live preview: **Start review** (the captain's own live review,
	 * when it is on) with a menu beside it of the other ways to review the same
	 * preview: review it yourself, **Request feedback from fleet** (lib/fleetreview.ts;
	 * while Fleet is on and this Mac is paired), or, once it is out for feedback,
	 * manage that, and copy the preview's address on this computer. Without the live
	 * review, the menu is the button.
	 */
	let {
		task,
		liveHref = null,
		onlive,
		fleet = false
	}: {
		task: FeedbackTask;
		/** The captain's own live review of this preview, when the feature is on. */
		liveHref?: string | null;
		onlive?: () => void;
		/** Fleet is on and this Mac is paired: the fleet can be asked. */
		fleet?: boolean;
	} = $props();

	let open = $state(false);
	let copied = $state(false);
	let root = $state<HTMLElement | null>(null);
	const out = $derived(fleet ? fleetFeedback.current(task.id) : null);

	$effect(() => {
		if (fleet) void fleetFeedback.load(task.id, (page.data.sessionToken as string) ?? '');
	});

	$effect(() => {
		if (!open) return;
		const away = (e: PointerEvent) => {
			if (root && !root.contains(e.target as Node)) open = false;
		};
		const esc = (e: KeyboardEvent) => {
			if (e.key === 'Escape') open = false;
		};
		addEventListener('pointerdown', away, true);
		addEventListener('keydown', esc);
		return () => {
			removeEventListener('pointerdown', away, true);
			removeEventListener('keydown', esc);
		};
	});

	async function copy() {
		try {
			await navigator.clipboard.writeText(task.url);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			// The browser refused the clipboard: nothing to show.
		}
		open = false;
	}

	function ask() {
		open = false;
		fleetFeedback.sheet = { kind: out ? 'manage' : 'request', task };
	}

	const item =
		'flex w-full cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none';
</script>

{#if liveHref || fleet}
	<span class="relative ml-1 inline-flex shrink-0" bind:this={root} data-review-menu>
		{#if liveHref}
			<a
				href={liveHref}
				target="_blank"
				rel="noopener"
				onclick={() => onlive?.()}
				class="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-l-md bg-sea px-2.5 text-xs font-semibold text-on-accent hover:bg-sea/90"
				title="Open the page itself with the review's button on it: comment on any part of it, or talk it through while a scribe records and hands Firstmate a feedback pack"
				data-live-review-start
				><span class="size-2 rounded-full bg-danger ring-2 ring-on-accent/70"></span>Start review</a
			>
			<button
				type="button"
				class="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-r-md border-l border-on-accent/30 bg-sea px-1.5 text-on-accent hover:bg-sea/90"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label="More ways to review"
				title="More ways to review"
				onclick={() => (open = !open)}
				data-review-more><ChevronDown class="size-3.5" aria-hidden="true" /></button
			>
		{:else}
			<button
				type="button"
				class="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-sea px-2.5 text-xs font-semibold text-on-accent hover:bg-sea/90"
				aria-haspopup="menu"
				aria-expanded={open}
				onclick={() => (open = !open)}
				data-review-more>Review<ChevronDown class="size-3.5" aria-hidden="true" /></button
			>
		{/if}
		{#if out && reviewLive(out)}
			<span
				class="absolute -top-1 -right-1 size-2.5 rounded-full bg-teal ring-2 ring-card"
				title="Out for fleet feedback"
			></span>
		{/if}
		{#if open}
			<div
				class="absolute top-[calc(100%+0.35rem)] right-0 z-40 w-80 rounded-lg border bg-popover p-1 text-sm shadow-lg max-md:w-[min(20rem,90vw)]"
				role="menu"
				data-review-menu-items
			>
				{#if liveHref}
					<a
						href={liveHref}
						target="_blank"
						rel="noopener"
						role="menuitem"
						class={item}
						onclick={() => {
							open = false;
							onlive?.();
						}}
					>
						<Mic class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span class="min-w-0">
							<b class="block font-medium">Review it yourself</b>
							<span class="block text-xs text-muted-foreground"
								>Live review: talk, mark areas, then approve or request changes.</span
							>
						</span>
					</a>
				{/if}
				{#if fleet}
					<button type="button" role="menuitem" class={item} onclick={ask} data-review-fleet>
						<Users class="mt-0.5 size-4 shrink-0 text-sea" aria-hidden="true" />
						<span class="min-w-0">
							{#if out}
								<b class="block font-medium"
									>{out.state === 'pending'
										? 'Waiting for your passkey · Manage…'
										: 'Out for fleet feedback · Manage…'}</b
								>
								<span class="block text-xs text-muted-foreground"
									>{out.fleet.name}: {out.reviewers.filter((r) => r.state !== 'removed').length}
									asked. Ends {new Date(out.expiresAt).toLocaleString([], {
										weekday: 'short',
										hour: '2-digit',
										minute: '2-digit'
									})}.</span
								>
							{:else}
								<b class="block font-medium">Request feedback from fleet…</b>
								<span class="block text-xs text-muted-foreground"
									>People in your fleet review this live preview in their own browser. Their verdict
									comes back here.</span
								>
							{/if}
						</span>
					</button>
				{/if}
				<div class="my-1 border-t" role="separator"></div>
				<button type="button" role="menuitem" class={item} onclick={copy}>
					<Copy class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span class="min-w-0">
						<b class="block font-medium">{copied ? 'Copied' : 'Copy the local address'}</b>
						<span class="block text-xs text-muted-foreground">Opens only on this computer.</span>
					</span>
				</button>
			</div>
		{/if}
	</span>
{/if}
