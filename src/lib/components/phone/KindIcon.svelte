<script lang="ts">
	import {
		CircleAlert,
		CircleQuestionMark,
		Eye,
		GitMerge,
		Hand,
		MessageSquare
	} from '@lucide/svelte';
	import type { InboxKind } from '$lib/inbox';

	/** A decision's kind as a small icon: merge, preview, review, blocker, hold or question. */
	let { kind, size = 15 }: { kind: InboxKind; size?: number } = $props();
	const Icon = $derived(
		kind === 'merge'
			? GitMerge
			: kind === 'preview'
				? Eye
				: kind === 'review'
					? MessageSquare
					: kind === 'blocked'
						? CircleAlert
						: kind === 'hold'
							? Hand
							: CircleQuestionMark
	);
</script>

<Icon {size} aria-hidden="true" />
