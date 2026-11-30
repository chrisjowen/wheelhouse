<script lang="ts">
	import { BookOpen, Check, KeyRound, Minus, Plug, Unplug } from '@lucide/svelte';
	import { invalidate } from '$app/navigation';
	import { poll } from '$lib/console';
	import { ago, clock } from '$lib/format';
	import { switchedOff, type FleetView } from '$lib/fleet';
	import { KNOWLEDGE_SCOPES, type KnowledgeView } from '$lib/knowledge';
	import ComingSoon from '$lib/components/wh/fleet/ComingSoon.svelte';
	import SwitchedOff from '$lib/components/wh/fleet/SwitchedOff.svelte';

	/**
	 * Fleet → Knowledge: this ship's access to its teams' Docket, which the gateway gives over
	 * the connector (wheelhouse-cloud docs/protocol.md §6.13). For each team, the MCP server
	 * Firstmate and its crews reach it through and what they may do there; or why there is
	 * none: not heard yet, not offered, in no team with Knowledge, or access taken away.
	 * Never a token: those stay in the Keychain. The rest of a team's place in the fleet (its
	 * dev portal, chat and reviews between ships) is coming soon (lib/fleet.ts).
	 */
	let { data } = $props();
	const view = $derived(data.knowledge as KnowledgeView);
	const membership = $derived(data.membership as FleetView | null);
	const off = $derived(switchedOff(membership, 'knowledge'));
	const fleetName = $derived(
		membership?.state === 'joined' && membership.fleet ? membership.fleet.name : null
	);
	let now = $state(Date.now());
	const host = (url: string | null) => (url ? (URL.parse(url)?.host ?? url) : 'the gateway');

	const STATES: Record<KnowledgeView['state'], string> = {
		connected: 'Connected',
		'not-in-team': 'Not in a team',
		removed: 'Access removed',
		'not-offered': 'Not offered',
		waiting: 'Not heard yet',
		'not-paired': 'Not in a fleet'
	};

	// Twice a minute while the page is shown: a team given or taken away shows by itself.
	$effect(() =>
		poll({
			load: async () => {
				now = Date.now();
				await invalidate('wh:knowledge');
				return null;
			},
			intervalMs: 30_000,
			immediate: false,
			onresult: () => {},
			onerror: () => {},
			doc: document
		})
	);
</script>

<svelte:head><title>Knowledge · Fleet · Wheelhouse</title></svelte:head>

<p class="mono-label">Fleet · Knowledge</p>
<h1 class="mt-2 text-[2.1rem] leading-tight">Team <em class="text-gold">knowledge</em></h1>
<p class="mt-2 max-w-prose text-muted-foreground">
	Your teams’ Docket (their services, APIs, repositories, docs, people and decisions) as an MCP
	server Firstmate and its crews use. The gateway gives this ship a short-lived key for each team
	over its connection; Wheelhouse keeps it in the Keychain (or a file only you can read) and
	registers each team with Claude Code.
</p>

<section
	class="mt-6 max-w-3xl rounded-lg border bg-card px-5 py-4 sm:px-6"
	aria-labelledby="knowledge-state"
	data-testid="knowledge-state"
	data-state={view.state}
>
	<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
		<h2 id="knowledge-state" class="font-display text-lg font-semibold">{STATES[view.state]}</h2>
		<span
			class={[
				'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs',
				view.online ? 'border-gold/60' : 'text-muted-foreground'
			]}
			data-testid="knowledge-online"
		>
			{#if view.online}<Plug class="size-3" aria-hidden="true" />Online through {host(
					view.gateway
				)}{:else}<Unplug class="size-3" aria-hidden="true" />Not connected now{/if}
		</span>
	</div>
	<p class="mt-1.5 max-w-prose text-sm text-muted-foreground">
		{#if view.state === 'connected'}
			{view.teams.length === 1 ? 'One team’s' : `${view.teams.length} teams’`} knowledge, for every Claude
			Code session of yours: Firstmate and each crew. A session started before a team was added sees it
			once it restarts.
		{:else if view.state === 'not-in-team'}
			You are in no team with Knowledge{fleetName ? ` in ${fleetName}` : ''}. When a team you’re in
			has it, its Docket shows here and Firstmate gets it, with nothing to set up.
		{:else if view.state === 'removed'}
			This ship’s knowledge access was taken away: you left the team, the team lost Knowledge, or an
			owner or admin took it back. Its servers were removed from Claude Code.
		{:else if view.state === 'not-offered'}
			{host(view.gateway)} gives ships no knowledge access: it has no Docket connected, or it is an older
			gateway.
		{:else}
			Knowledge access comes over this ship’s connection to {host(view.gateway)}, which runs while
			remote access is on (<a class="underline" href="/fleet/remotes">Fleet → Remotes</a>). Nothing
			heard yet.
		{/if}
		{#if view.receivedAt}<span class="block pt-1 text-xs"
				>Last word from the gateway {ago(view.receivedAt, now)}.</span
			>{/if}
	</p>
</section>

{#if off && view.state !== 'connected'}
	<SwitchedOff feature={off} fleet={fleetName} />
{/if}

{#if view.teams.length}
	<h2 class="mono-label mt-8">Teams</h2>
	<ul class="mt-3 grid max-w-3xl gap-4" data-testid="knowledge-teams">
		{#each view.teams as team (team.slug)}
			<li class="rounded-lg border bg-card px-5 py-4 sm:px-6" data-testid="knowledge-team">
				<div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
					<h3 class="flex items-center gap-2 font-display text-xl">
						<BookOpen class="size-4 text-gold" aria-hidden="true" />{team.name}
					</h3>
					<span class="text-xs tracking-wide text-muted-foreground uppercase">{team.role}</span>
				</div>
				<p class="mt-2 text-sm">
					MCP server <code class="rounded border border-hair px-1.5 py-0.5 font-mono text-xs"
						>{team.server}</code
					>
					<span class="text-muted-foreground">· tools read as</span>
					<code class="font-mono text-xs text-muted-foreground">mcp__{team.server}__…</code>
				</p>
				<ul class="mt-3 grid gap-1.5 text-sm" aria-label="What crews may do">
					{#each KNOWLEDGE_SCOPES as s (s.scope)}
						{@const may = team.scopes.includes(s.scope)}
						<li class={['flex items-start gap-2', may ? '' : 'text-muted-foreground']}>
							{#if may}<Check
									class="mt-0.5 size-4 shrink-0 text-gold"
									aria-label="Allowed"
								/>{:else}<Minus class="mt-0.5 size-4 shrink-0" aria-label="Not allowed" />{/if}
							<span
								>{s.label}<span class="ml-2 font-mono text-[0.7rem] text-muted-foreground"
									>{s.tools}</span
								></span
							>
						</li>
					{/each}
				</ul>
				<p
					class="mt-3 flex items-start gap-2 border-t border-hair pt-3 text-xs text-muted-foreground"
				>
					<KeyRound class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
					{#if team.expired}
						Its key expired at {clock(team.expiresAt)}; a new one comes when this ship is connected
						again.
					{:else}
						Its key lasts an hour and is replaced every half hour; the next by {clock(
							team.refreshAt
						)}.
					{/if}
				</p>
			</li>
		{/each}
	</ul>
{/if}

{#if view.registration?.error}
	<p
		class="mt-4 max-w-3xl rounded-md border border-dashed px-4 py-3 text-sm"
		data-testid="knowledge-registration-error"
	>
		{view.registration.error}
	</p>
{/if}

{#if view.withdrawn.length}
	<h2 class="mono-label mt-8">Access removed</h2>
	<ul class="mt-3 grid max-w-3xl gap-1 text-sm" data-testid="knowledge-withdrawn">
		{#each view.withdrawn as w (w.slug + w.at)}
			<li class="flex flex-wrap justify-between gap-x-4 border-b border-hair py-1.5">
				<span>{w.name}</span><span class="text-muted-foreground">{ago(w.at, now)}</span>
			</li>
		{/each}
	</ul>
{/if}

<ComingSoon title="More of your team, in the fleet" testid="knowledge-coming-soon">
	Your team’s dev portal (its services and APIs, and how each one touches you), team chat, and
	reviews between ships arrive in a coming release. Until then, Firstmate and its crews reach your
	teams’ Docket through the connection above.
</ComingSoon>
