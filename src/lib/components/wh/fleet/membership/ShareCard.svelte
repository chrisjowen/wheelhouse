<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { SESSION_HEADER } from '$lib/client/messages';
	import { ago } from '$lib/format';
	import {
		SHARE_GROUP_LABEL,
		SHARE_GROUPS,
		type ShareGroup,
		type ShareSettings,
		type ShareView
	} from '$lib/shipevents';
	import Switch from '../../Switch.svelte';

	/**
	 * Fleet's "Share with your fleets" (its Sharing tab): what this Mac's ship tells the team
	 * fleets it is in about its work, as it happens (tasks and each step of their passage, PRs,
	 * screenshots, documents and previews), one switch for all and one for each. Names and
	 * links only, never a file. They go only while this Mac is connected and Fleet is on.
	 */
	let {
		now,
		onview
	}: {
		now: number;
		/** Told each view, for Fleet's chart and chips. */
		onview?: (view: ShareView) => void;
	} = $props();

	let view = $state<ShareView | null>(null);
	let error = $state('');
	let busy = $state(false);

	onMount(() => {
		void load();
	});
	$effect(() => {
		if (view) onview?.(view);
	});

	async function load() {
		try {
			const r = await fetch('/api/fleet/share');
			const got = r.ok ? ((await r.json()) as ShareView | null) : null;
			if (got?.settings) view = got;
		} catch {
			view = null;
		}
	}

	async function change(next: { on?: boolean; groups?: Partial<Record<ShareGroup, boolean>> }) {
		if (!view) return;
		const was = view;
		// Show the change at once; put it back if Wheelhouse refuses it.
		view = {
			...view,
			settings: {
				on: next.on ?? view.settings.on,
				groups: { ...view.settings.groups, ...next.groups }
			} as ShareSettings
		};
		busy = true;
		error = '';
		try {
			const r = await fetch('/api/fleet/share', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[SESSION_HEADER]: page.data.sessionToken as string
				},
				body: JSON.stringify({ settings: next })
			});
			const body = (await r.json().catch(() => null)) as (ShareView & { message?: string }) | null;
			if (!r.ok || !body?.settings) {
				view = was;
				error = body?.message ?? `Wheelhouse could not change that (${r.status}).`;
			} else view = body;
		} catch {
			view = was;
			error = 'Wheelhouse could not be reached. Try again.';
		} finally {
			busy = false;
		}
	}

	const status = $derived(
		!view
			? ''
			: !view.settings.on
				? 'Off: your fleets hear nothing of your work.'
				: view.sending
					? view.queued
						? `Sending · ${view.queued} waiting to go`
						: view.lastSentAt
							? `Sending as it happens · last ${ago(view.lastSentAt, now)}`
							: 'Sending as it happens'
					: (view.why ?? 'Not sending now.')
	);
</script>

{#if view}
	<section aria-labelledby="membership-share" data-testid="share-card">
		<div class="mb-2.5 flex items-baseline justify-between gap-3">
			<h3 id="membership-share" class="mono-label">Share with your fleets</h3>
			<span class="text-[0.8rem] text-muted-foreground">from this ship</span>
		</div>
		<div class="rounded-xl border bg-card">
			<div class="flex items-center gap-3 border-b px-4 py-3">
				<span class="min-w-0 flex-1">
					<b class="block font-medium">Tell my fleets what my crew is doing</b>
					<span
						class="block text-[0.8rem] {view.settings.on && view.sending
							? 'text-success'
							: 'text-muted-foreground'}"
						data-testid="share-state">{status}</span
					>
				</span>
				<Switch
					checked={view.settings.on}
					label="Share with your fleets"
					disabled={busy}
					onchange={(on) => change({ on })}
				/>
			</div>
			<ul class="m-0 list-none divide-y p-0 {view.settings.on ? '' : 'opacity-55'}">
				{#each SHARE_GROUPS as g (g)}
					<li class="flex items-center gap-3 px-4 py-2.5" data-share={g}>
						<span class="min-w-0 flex-1">
							<span class="block text-sm">{SHARE_GROUP_LABEL[g].label}</span>
							<span class="block text-xs text-muted-foreground">{SHARE_GROUP_LABEL[g].hint}</span>
						</span>
						<Switch
							checked={view.settings.groups[g]}
							label={SHARE_GROUP_LABEL[g].label}
							disabled={busy || !view.settings.on}
							onchange={(on) => change({ groups: { [g]: on } })}
						/>
					</li>
				{/each}
			</ul>
		</div>
		{#if error}<p class="mt-2 text-[0.8rem] text-danger" role="alert">{error}</p>{/if}
		<p class="mt-2 text-[0.8rem] text-muted-foreground">
			Names and links only, never a file’s contents. A preview or file on this Mac opens only here.
		</p>
	</section>
{/if}
