<script lang="ts">
	/**
	 * A link to a task's page (`/tasks/<id>`, `?tab=` kept), from anywhere (the
	 * Logbook, the chat, a document, search…), opens the home page focused on
	 * that task, without the round trip through the page's redirect; a modified
	 * click, a new tab or a download is left alone, and so are a task's own
	 * pages (its document reader).
	 */
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { taskLink } from '$lib/decisionhome';

	function intercept(e: MouseEvent) {
		if (e.defaultPrevented || e.button !== 0) return;
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		const a = (e.target as Element | null)?.closest?.('a[href]');
		if (!(a instanceof HTMLAnchorElement)) return;
		if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return;
		let url: URL;
		try {
			url = new URL(a.href, location.href);
		} catch {
			return;
		}
		if (url.origin !== location.origin) return;
		const t = taskLink(url);
		if (!t) return;
		e.preventDefault();
		const tab = t.tab ? `&tab=${encodeURIComponent(t.tab)}` : '';
		void goto(`/?task=${encodeURIComponent(t.id)}${tab}`);
	}

	onMount(() => {
		// Before the router's own click handling, which leaves a prevented click alone.
		window.addEventListener('click', intercept, true);
		return () => window.removeEventListener('click', intercept, true);
	});
</script>
