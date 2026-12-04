<script lang="ts">
	import { page } from '$app/state';
	import { SESSION_HEADER } from '$lib/client/messages';
	import { untrack } from 'svelte';
	import SettingsNav from '$lib/components/wh/settings/SettingsNav.svelte';
	import type { FeatureFlag, FeatureSettings } from '$lib/server/features';

	let { data } = $props();
	let saved = $state<FeatureSettings>(untrack(() => data.saved));
	let busy = $state<FeatureFlag | null>(null);
	let message = $state('');
	let problem = $state('');

	async function change(feature: FeatureFlag, input: HTMLInputElement) {
		const enabled = input.checked;
		busy = feature;
		message = '';
		problem = '';
		try {
			const response = await fetch('/api/features', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					[SESSION_HEADER]: page.data.sessionToken as string
				},
				body: JSON.stringify({ feature, enabled })
			});
			const body = (await response.json()) as {
				saved?: FeatureSettings;
				restartRequired?: boolean;
				message?: string;
			};
			if (!response.ok || !body.saved)
				throw new Error(body.message ?? 'Could not save this setting.');
			saved = body.saved;
			message =
				feature === 'automaticProviderSwitching'
					? 'Saved. Automatic provider switching is updated immediately.'
					: feature === 'allHands'
						? 'Saved. Reload the Firstmate page to see it.'
						: feature === 'atSea'
							? 'Saved. Reload the Firstmate page to see At sea beside On deck.'
							: 'Saved. Restart Wheelhouse to apply the change.';
		} catch (error) {
			problem = (error as Error).message;
			input.checked = saved[feature];
		} finally {
			busy = null;
		}
	}
</script>

<svelte:head><title>Experimental features · Wheelhouse</title></svelte:head>

<main class="px-4 py-6 sm:px-6 lg:px-10">
	<div class="surface px-5 py-6 sm:px-8 sm:py-8">
		<SettingsNav />
		<h1 class="mt-6 text-2xl">Experimental features</h1>
		<p class="mt-1 max-w-prose text-sm text-muted-foreground">
			Automatic provider switching is on by default and can be disabled here; All hands and At sea
			are off until you turn them on. Fleet, live mode, live review sessions and chat lanes are now
			part of Wheelhouse, always on.
		</p>

		<div class="mt-6 divide-y rounded-lg border">
			{#each [{ id: 'automaticProviderSwitching' as const, title: 'Automatic provider switching', detail: 'Detect worker usage-limit and credit errors, mark the provider out, and relaunch the task on an eligible dispatch profile.' }, { id: 'allHands' as const, title: 'All hands', detail: 'On deck as one list, most pressing first, each line led by its crewmember: a pixel pirate posed from its work, jumping when it needs you. Firstmate can show the whole crew in the chat with the All hands card.' }, { id: 'atSea' as const, title: 'At sea', detail: 'On the Firstmate page, the right-hand column toggles between On deck and At sea: every task a ship around Firstmate’s flagship, sailing in close and signalling when it needs you. Pick a ship and the chat shows that task’s own stream, its latest messages first, with everything the chat has.' }] as feature (feature.id)}
				<label class="flex cursor-pointer items-start gap-4 p-4">
					<input
						class="mt-1 size-4 accent-primary"
						type="checkbox"
						checked={saved[feature.id]}
						disabled={busy !== null}
						aria-label={`Enable ${feature.title}`}
						onchange={(event) => change(feature.id, event.currentTarget)}
					/>
					<span class="min-w-0">
						<span class="block font-medium">{feature.title}</span>
						<span class="mt-1 block text-sm text-muted-foreground">{feature.detail}</span>
					</span>
				</label>
			{/each}
		</div>
		{#if message}<p class="mt-4 text-sm" role="status">{message}</p>{/if}
		{#if problem}<p class="mt-4 text-sm text-danger" role="alert">{problem}</p>{/if}
	</div>
</main>
