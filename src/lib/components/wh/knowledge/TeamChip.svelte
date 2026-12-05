<script lang="ts">
	import { Check, Users } from '@lucide/svelte';
	import { Popover } from 'bits-ui';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { knowledgeChange } from '$lib/client/fleet';

	/**
	 * The header's team chip: the team this ship works for, so it shows on every page which
	 * team's knowledge Firstmate and its crews use and file into. It opens a switcher when the
	 * ship reaches more than one team, and links to Fleet → Knowledge.
	 */
	interface ChipTeam {
		slug: string;
		name: string;
		role: string;
	}
	let { team, teams }: { team: ChipTeam; teams: ChipTeam[] } = $props();

	let open = $state(false);
	let busy = $state<string | null>(null);
	let error = $state('');

	const initials = (name: string) =>
		name
			.split(/\s+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((w) => w[0]!.toUpperCase())
			.join('');

	async function choose(slug: string) {
		if (slug === team.slug) {
			open = false;
			return;
		}
		busy = slug;
		error = '';
		const r = await knowledgeChange(page.data.sessionToken as string, { worksFor: slug });
		busy = null;
		if (!r.ok) {
			error = r.error;
			return;
		}
		open = false;
		await invalidateAll();
	}
</script>

<Popover.Root bind:open>
	<Popover.Trigger
		class="hidden h-8 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-border bg-card/60 py-1 pr-3 pl-1 text-sm text-muted-foreground hover:bg-muted/60 md:flex"
		aria-label="Team: {team.name}, {team.role}. This ship works for it."
		data-testid="team-chip"
	>
		<span
			class="grid size-6 place-items-center rounded-full bg-gold/15 text-[0.65rem] font-semibold text-gold"
			aria-hidden="true">{initials(team.name)}</span
		>
		<span>Team <span class="font-medium text-foreground">{team.name}</span></span>
	</Popover.Trigger>
	<Popover.Portal>
		<Popover.Content
			align="start"
			sideOffset={6}
			class="z-50 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-md bg-popover p-1.5 text-popover-foreground shadow-md ring-1 ring-foreground/10"
		>
			<p class="mono-label px-2.5 pt-2 pb-1.5">This ship works for</p>
			<ul data-testid="team-chip-teams">
				{#each teams as t (t.slug)}
					<li>
						<button
							type="button"
							class="flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm hover:bg-muted/60 disabled:cursor-default"
							disabled={!!busy}
							aria-current={t.slug === team.slug ? 'true' : undefined}
							onclick={() => choose(t.slug)}
						>
							<span
								class="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[0.65rem] font-semibold"
								aria-hidden="true">{initials(t.name)}</span
							>
							<span class="min-w-0 flex-1 truncate"
								>{t.name} <span class="text-xs text-muted-foreground">· {t.role}</span></span
							>
							{#if t.slug === team.slug}<Check
									class="size-4 text-success"
									aria-label="Chosen"
								/>{/if}
							{#if busy === t.slug}<span class="text-xs text-muted-foreground">Saving…</span>{/if}
						</button>
					</li>
				{/each}
			</ul>
			<p class="px-2.5 pt-1 pb-2 text-xs text-muted-foreground">
				Crews search every team you’re on, and file what they learn into this one.
			</p>
			{#if error}<p class="px-2.5 pb-2 text-xs text-danger" role="alert">{error}</p>{/if}
			<a
				href="/fleet/knowledge"
				class="flex items-center gap-2 rounded-sm border-t border-hair px-2.5 py-2 text-sm hover:bg-muted/60"
				onclick={() => (open = false)}
				><Users class="size-4 text-muted-foreground" aria-hidden="true" />Team knowledge</a
			>
		</Popover.Content>
	</Popover.Portal>
</Popover.Root>
