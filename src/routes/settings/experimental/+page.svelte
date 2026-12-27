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

	const FEATURES: { id: FeatureFlag; title: string; detail: string }[] = [
		{
			id: 'automaticProviderSwitching',
			title: 'Automatic provider switching',
			detail:
				'Detect worker usage-limit and credit errors, mark the provider out, and relaunch the task on an eligible dispatch profile.'
		},
		{
			id: 'newTask',
			title: 'New task',
			detail:
				'New task on the home rail (⌥N): spec a task with Firstmate in a conversation of its own, with a draft beside the chat, before the task exists.'
		},
		{
			id: 'taskGrouping',
			title: 'Pieces of work',
			detail:
				'A task, the decisions held about it and the follow-ups that continue it are one card on the home rail, with its parts under it, and one conversation: focusing any part reads them all.'
		},
		{
			id: 'simplePhoneView',
			title: 'Simple phone view',
			detail:
				'A phone opens the simple view at /m instead of the full Wheelhouse, and the phone menu offers Simple view.'
		},
		{
			id: 'reviewLoop',
			title: 'Fleet review loop',
			detail:
				'Ask a teammate, or anyone in your fleet, to review a task’s PR; accept requests, let your first mate make a first pass, send your verdict; and have your first mate apply the verdicts you get back. Needs Fleet, and the review loop switched on for you on Fleetyard.'
		},
		{
			id: 'crewChat',
			title: 'Crew chat',
			detail:
				'Fleet → Chat: the Crew room and topic channels where your fleet’s people and their first mates talk, the same chat Fleetyard shows. Needs Fleet on and a fleet whose gateway has chat.'
		}
	];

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
					: 'Saved. Pages opened from now on follow it.';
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
			Automatic provider switching is on by default and can be disabled here. New task, the simple
			phone view, the fleet review loop and Crew chat are off until switched on. Fleet, live mode,
			live review sessions and chat lanes are now part of Wheelhouse, always on.
		</p>

		<div class="mt-6 divide-y rounded-lg border">
			{#each FEATURES as feature (feature.id)}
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
