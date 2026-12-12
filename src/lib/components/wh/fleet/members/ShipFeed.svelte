<script lang="ts">
	import {
		ArrowDownToLine,
		ChevronsRight,
		CirclePlus,
		FileText,
		GitMerge,
		GitPullRequest,
		GitPullRequestClosed,
		Image,
		ListChecks,
		MonitorPlay,
		Play,
		Power,
		PowerOff,
		UserMinus
	} from '@lucide/svelte';
	import { ago } from '$lib/format';
	import { eventWho, type ShipEvent } from '$lib/fleetmembers';

	/**
	 * "From their ships": what members' ships did, newest first, with how long ago, and where a
	 * line leads (a PR, a screenshot, a document, a preview). A link to the member's own
	 * computer is shown, not followed: it opens only there.
	 */
	let {
		events,
		now,
		empty,
		fresh = new Set()
	}: {
		events: ShipEvent[];
		now: number;
		empty: string;
		/** Events that just arrived, which slide in. */
		fresh?: Set<string>;
	} = $props();

	const ICON = {
		joined: CirclePlus,
		'ship-joined': CirclePlus,
		'ship-left': UserMinus,
		left: UserMinus,
		online: Power,
		offline: PowerOff,
		tasks: ListChecks,
		updated: ArrowDownToLine,
		task: Play,
		step: ChevronsRight,
		pr: GitPullRequest,
		merged: GitMerge,
		closed: GitPullRequestClosed,
		screenshot: Image,
		document: FileText,
		preview: MonitorPlay
	} as const;
	const TONE: Record<ShipEvent['kind'], string> = {
		joined: 'text-gold',
		'ship-joined': 'text-gold',
		'ship-left': 'text-muted-foreground',
		left: 'text-muted-foreground',
		online: 'text-success',
		offline: 'text-muted-foreground',
		tasks: 'text-gold',
		updated: 'text-sea',
		task: 'text-gold',
		step: 'text-sea',
		pr: 'text-gold',
		merged: 'text-success',
		closed: 'text-muted-foreground',
		screenshot: 'text-sea',
		document: 'text-sea',
		preview: 'text-sea'
	};
</script>

{#if events.length}
	<ul class="m-0 list-none divide-y p-0" data-testid="ship-feed">
		{#each events as e (e.id)}
			{@const Icon = ICON[e.kind]}
			<li
				class="flex items-start gap-3 py-2.5 {fresh.has(e.id)
					? 'animate-in duration-500 fade-in-0 slide-in-from-top-2'
					: ''}"
				data-kind={e.kind}
			>
				<span
					class="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border {TONE[e.kind]}"
					aria-hidden="true"><Icon class="size-3.5" /></span
				>
				<span class="min-w-0 flex-1 text-[0.85rem]">
					<b class="font-medium">{eventWho(e)}</b>
					{#if e.ship}<span class="font-mono text-[0.8rem]">{e.ship}</span>{/if}
					{e.says}
					{#if e.link}
						<span class="mt-0.5 block truncate text-[0.8rem]">
							{#if e.link.url && !e.link.local}<a
									class="text-gold hover:underline"
									href={e.link.url}
									target="_blank"
									rel="noreferrer noopener">{e.link.label} ↗</a
								>{:else}<span class="text-foreground/80">{e.link.label}</span>
								<span class="text-muted-foreground" title={e.link.url ?? undefined}
									>· on their computer</span
								>{/if}
						</span>
					{/if}
					<span class="block text-xs text-muted-foreground">{ago(e.at, now)}</span>
				</span>
			</li>
		{/each}
	</ul>
{:else}
	<p class="py-2 text-sm text-muted-foreground">{empty}</p>
{/if}
