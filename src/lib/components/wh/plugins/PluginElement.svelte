<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { postFeedback, postSummary } from '$lib/client/feedback';
	import { changePlugin } from '$lib/client/plugins';
	import { launchAndOpen, serviceStatus } from '$lib/client/services';
	import {
		mountElement,
		pluginHost,
		type Importer,
		type PluginElement
	} from '$lib/plugins/elements';
	import type { PreviewContext, SlotEntry } from '$lib/plugins/types';

	/**
	 * An installed plugin's custom element, mounted in the browser only. A bundle
	 * that fails to load, or never defines the tag, says why (or, `quiet`, shows
	 * nothing); a new provider value is handed to the same element. The element
	 * gets `host`, which starts its own plugin's companion services and, with
	 * the `feedback` capability, has the preview helper tidy a feedback list
	 * and sends Firstmate one, and saves the plugin's own settings, with the
	 * page's session token, so the element need not handle it. A preview.action
	 * element also gets `preview`, the preview it acts on (PreviewContext).
	 */
	let {
		entry,
		data,
		preview = undefined,
		quiet = false,
		importer
	}: {
		entry: SlotEntry;
		data: unknown;
		preview?: PreviewContext;
		quiet?: boolean;
		importer?: Importer;
	} = $props();

	// Only a new tag or bundle remounts; a refreshed entry with the same ones keeps its element.
	const tag = $derived('element' in entry.render ? entry.render.element : '');
	const ui = $derived(entry.ui ?? null);
	let host = $state<HTMLDivElement | null>(null);
	let el = $state<PluginElement | null>(null);
	let failure = $state<string | null>(null);

	$effect(() => {
		if (!host || !tag) return;
		const at = host;
		let gone = false;
		let made: PluginElement | null = null;
		failure = null;
		mountElement(at, {
			tag,
			ui,
			data: untrack(() => data),
			entry: untrack(() => entry),
			host: pluginHost(
				untrack(() => entry),
				{
					status: serviceStatus,
					launch: launchAndOpen,
					feedback: postFeedback,
					summarise: postSummary,
					settings: async (plugin, answers, token) => {
						const r = await changePlugin(plugin, { settings: answers }, token);
						return r.ok ? { ok: true } : { ok: false, error: r.error };
					},
					token: () => (page.data.sessionToken as string) ?? ''
				}
			),
			importer
		}).then(
			(e) => {
				made = e;
				if (gone) e.remove();
				else el = e;
			},
			(e: Error) => {
				if (!gone) failure = e.message;
			}
		);
		return () => {
			gone = true;
			made?.remove();
			el = null;
		};
	});

	$effect(() => {
		if (!el) return;
		// The preview first: a data setter that renders sees what it acts on.
		if (preview !== undefined) el.preview = preview;
		el.entry = entry;
		el.data = data;
	});
</script>

<div bind:this={host} class="contents" data-plugin-element={tag}></div>
{#if failure && !quiet}
	<p class="text-sm text-muted-foreground">
		Not available. The {entry.pluginId} plugin’s element could not be shown: {failure}.
	</p>
{/if}
