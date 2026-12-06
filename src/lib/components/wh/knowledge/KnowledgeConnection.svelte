<script lang="ts">
	import { Check, ChevronDown, KeyRound, Minus, Plug, Unplug } from '@lucide/svelte';
	import { ago, clock } from '$lib/format';
	import { KNOWLEDGE_SCOPES, type KnowledgeView } from '$lib/knowledge';

	/**
	 * This ship's connection to its teams' knowledge, as the connector keeps it (never a
	 * token): its state in plain words, each team's MCP server and what crews may do there,
	 * when its key is replaced, any trouble registering it with Claude Code and the teams
	 * whose access went. Folded away under its state, the detail opens on demand.
	 */
	let { view, now, open = false }: { view: KnowledgeView; now: number; open?: boolean } = $props();

	const STATES: Record<KnowledgeView['state'], string> = {
		connected: 'Connected',
		'not-in-team': 'Not in a team',
		removed: 'Access removed',
		'not-offered': 'Not offered',
		waiting: 'Not heard yet',
		'not-paired': 'Not in a fleet'
	};
	const host = (url: string | null) => (url ? (URL.parse(url)?.host ?? url) : 'the gateway');
</script>

<details
	class="group mt-4 rounded-lg border bg-card"
	{open}
	data-testid="knowledge-state"
	data-state={view.state}
>
	<summary
		class="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 select-none [&::-webkit-details-marker]:hidden"
	>
		<span class="font-medium">Connection</span>
		<span class="text-sm text-muted-foreground">{STATES[view.state]}</span>
		<span
			class={[
				'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs',
				view.online ? 'border-success/35 text-success' : 'text-muted-foreground'
			]}
			data-testid="knowledge-online"
		>
			{#if view.online}<Plug class="size-3" aria-hidden="true" />Online through {host(
					view.gateway
				)}{:else}<Unplug class="size-3" aria-hidden="true" />Not connected now{/if}
		</span>
		<ChevronDown
			class="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180"
			aria-hidden="true"
		/>
	</summary>
	<div class="border-t border-hair px-4 py-4 text-sm">
		<p class="max-w-prose text-muted-foreground">
			{#if view.state === 'connected'}
				{view.teams.length === 1 ? 'One team’s' : `${view.teams.length} teams’`} knowledge, for every
				Claude Code session of yours: Firstmate and each crew. A session started before a team was added
				sees it once it restarts. Other agents (such as Pi) do not reach it yet.
			{:else if view.state === 'not-in-team'}
				You’re on no team with knowledge yet. When a team you’re on has it, it shows here and
				Firstmate gets it, with nothing to set up.
			{:else if view.state === 'removed'}
				This ship’s access was taken away: you left the team, the team lost its knowledge, or an
				owner or admin took it back. Its servers were removed from Claude Code.
			{:else if view.state === 'not-offered'}
				{host(view.gateway)} gives ships no team knowledge: it has no Docket connected, or it is an older
				gateway.
			{:else}
				Team knowledge comes over this ship’s connection to {host(view.gateway)}, which runs while
				remote access is on (<a class="underline" href="/settings/remote"
					>Settings → Remote access</a
				>). Nothing heard yet.
			{/if}
			{#if view.receivedAt}<span class="block pt-1 text-xs"
					>Last word from the gateway {ago(view.receivedAt, now)}.</span
				>{/if}
		</p>

		{#if view.teams.length}
			<ul class="mt-4 grid gap-3" data-testid="knowledge-teams">
				{#each view.teams as team (team.slug)}
					<li class="rounded-md border border-hair px-4 py-3" data-testid="knowledge-team">
						<div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
							<span class="font-medium">{team.name}</span>
							<span class="text-xs text-muted-foreground">{team.role}</span>
						</div>
						<p class="mt-1.5 text-xs text-muted-foreground">
							MCP server <code class="rounded border border-hair px-1.5 py-0.5 font-mono"
								>{team.server}</code
							>
							· tools read as <code class="font-mono">mcp__{team.server}__…</code>
						</p>
						<ul class="mt-2 grid gap-1 text-sm" aria-label="What crews may do">
							{#each KNOWLEDGE_SCOPES as s (s.scope)}
								{@const may = team.scopes.includes(s.scope)}
								<li class={['flex items-start gap-2', may ? '' : 'text-muted-foreground']}>
									{#if may}<Check
											class="mt-0.5 size-4 shrink-0 text-success"
											aria-label="Allowed"
										/>{:else}<Minus class="mt-0.5 size-4 shrink-0" aria-label="Not allowed" />{/if}
									<span>{s.label}</span>
								</li>
							{/each}
						</ul>
						<p class="mt-2 flex items-start gap-2 text-xs text-muted-foreground">
							<KeyRound class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
							{#if team.expired}
								Its key expired at {clock(team.expiresAt)}; a new one comes when this ship is
								connected again.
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
				class="mt-3 rounded-md border border-dashed px-3 py-2"
				data-testid="knowledge-registration-error"
			>
				{view.registration.error}
			</p>
		{/if}

		{#if view.withdrawn.length}
			<p class="mono-label mt-4">Access removed</p>
			<ul class="mt-2 grid gap-1" data-testid="knowledge-withdrawn">
				{#each view.withdrawn as w (w.slug + w.at)}
					<li class="flex flex-wrap justify-between gap-x-4 border-b border-hair py-1.5">
						<span>{w.name}</span><span class="text-muted-foreground">{ago(w.at, now)}</span>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</details>
