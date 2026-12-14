<script lang="ts">
	import { onMount } from 'svelte';
	import SettingsNav from '$lib/components/wh/settings/SettingsNav.svelte';
	import { FOCUS_RAIL, homeLayout } from '$lib/client/layout.svelte';

	/**
	 * Settings → Layout: how the Firstmate page's task rail shows while a task
	 * is focused on a wide screen, beside the chat and the task's logbook. Kept
	 * in this browser, like the side the rail docks to.
	 */
	onMount(() => homeLayout.load());
</script>

<svelte:head><title>Layout · Wheelhouse</title></svelte:head>

<main class="px-4 py-6 sm:px-6 lg:px-10">
	<div class="surface px-5 py-6 sm:px-8 sm:py-8">
		<SettingsNav />
		<h1 class="mt-6 text-2xl">Layout</h1>
		<p class="mt-1 max-w-prose text-sm text-muted-foreground">
			On a wide screen, a focused task keeps the chat on the left and its passage and timeline in a
			column on the right; its other views slide out over the chat.
		</p>

		<fieldset class="mt-8 max-w-xl" data-focus-rail-setting>
			<legend class="font-medium">The task rail while a task is focused</legend>
			<div class="mt-3 space-y-2">
				{#each FOCUS_RAIL as c (c.id)}
					<label
						class="flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3 has-checked:border-gold/60 has-checked:bg-gold/5"
					>
						<input
							type="radio"
							name="focus-rail"
							value={c.id}
							class="mt-1 accent-[var(--gold)]"
							checked={homeLayout.focusRail === c.id}
							onchange={() => homeLayout.setFocusRail(c.id)}
						/>
						<span>
							<span class="block text-sm font-medium">{c.label}</span>
							<span class="block text-sm text-muted-foreground">{c.hint}</span>
						</span>
					</label>
				{/each}
			</div>
			<p class="mt-3 text-xs text-muted-foreground">
				Kept in this browser. With no task focused the rail is always shown in full.
			</p>
		</fieldset>
	</div>
</main>
