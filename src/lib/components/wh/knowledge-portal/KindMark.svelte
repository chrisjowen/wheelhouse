<script lang="ts">
	import {
		Box,
		Database,
		FileText,
		GitBranch,
		Globe,
		Package,
		Plug,
		Rocket,
		Server,
		User,
		Users,
		Workflow,
		Wrench
	} from '@lucide/svelte';
	import { kindStyle } from '$lib/knowledge-portal';

	/** A kind of record as a small coloured mark: its icon on a tint of its colour. */
	let { type, size = 'md' }: { type: string; size?: 'sm' | 'md' | 'lg' } = $props();
	const ICONS = {
		service: Server,
		api: Plug,
		datastore: Database,
		pipeline: Wrench,
		deployment: Rocket,
		environment: Globe,
		repository: GitBranch,
		library: Package,
		flow: Workflow,
		doc: FileText,
		person: User,
		team: Users
	} as const;
	const Icon = $derived(ICONS[type as keyof typeof ICONS] ?? Box);
	const tone = $derived(kindStyle(type).tone);
</script>

<span
	class={[
		'grid shrink-0 place-items-center rounded-md border',
		size === 'sm' ? 'size-6' : size === 'lg' ? 'size-10' : 'size-8'
	]}
	style="color: {tone}; border-color: color-mix(in srgb, {tone} 35%, transparent); background: color-mix(in srgb, {tone} 10%, transparent)"
	aria-hidden="true"
	><Icon class={size === 'sm' ? 'size-3.5' : size === 'lg' ? 'size-5' : 'size-4'} /></span
>
