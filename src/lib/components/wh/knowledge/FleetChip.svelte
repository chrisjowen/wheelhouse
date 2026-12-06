<script lang="ts">
	import { Anchor, BookMarked, Check, Plus, ShieldOff } from '@lucide/svelte';
	import { Popover } from 'bits-ui';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { knowledgeChange } from '$lib/client/fleet';
	import { lookAtFleet } from '$lib/client/fleets';
	import { accessRemoved, initials, roleWord, type FleetsView } from '$lib/fleets';

	/**
	 * The header's fleet chip (the Fleet plugin's): the fleet the captain is looking at, on
	 * every page, with "none yet" before there is one. It opens a switcher: their fleets,
	 * whether this Mac is in each, a way to make or join another, and the team this ship
	 * works for, whose knowledge Firstmate and its crews use and file into.
	 */
	interface ChipTeam {
		slug: string;
		name: string;
		role: string;
	}
	let {
		fleets,
		team = null
	}: { fleets: FleetsView; team?: { team: ChipTeam; teams: ChipTeam[] } | null } = $props();

	let open = $state(false);
	let busy = $state<string | null>(null);
	let error = $state('');

	const list = $derived(fleets.list?.fleets ?? []);
	const current = $derived(fleets.current);
	const removed = $derived(accessRemoved(current));
	const label = $derived(
		current ? (current.kind === 'personal' ? 'Just me' : current.name) : 'none yet'
	);

	async function show(slug: string) {
		if (slug !== current?.slug) {
			busy = slug;
			await lookAtFleet(slug);
			busy = null;
		}
		open = false;
	}

	async function worksFor(slug: string) {
		if (!team || slug === team.team.slug) return;
		busy = `team:${slug}`;
		error = '';
		const r = await knowledgeChange(page.data.sessionToken as string, { worksFor: slug });
		busy = null;
		if (!r.ok) {
			error = r.error;
			return;
		}
		await invalidateAll();
	}
</script>

{#if !current}
	<a
		href="/fleet"
		class="hidden h-8 shrink-0 items-center gap-2 rounded-full border border-dashed border-border bg-card/60 py-1 pr-3 pl-1 text-sm text-muted-foreground hover:bg-muted/60 md:flex"
		aria-label="Fleet: none yet. Make or join one."
		data-testid="team-chip"
	>
		<span class="grid size-6 place-items-center rounded-full bg-muted" aria-hidden="true"
			><Anchor class="size-3.5" /></span
		>
		<span>Fleet <span class="text-foreground">none yet</span></span>
	</a>
{:else}
	<Popover.Root bind:open>
		<Popover.Trigger
			class="hidden h-8 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-border bg-card/60 py-1 pr-3 pl-1 text-sm text-muted-foreground hover:bg-muted/60 md:flex"
			aria-label="Fleet: {label}{removed ? ', this Mac is out of it' : ''}. Switch fleet."
			data-testid="team-chip"
		>
			<span
				class="grid size-6 place-items-center rounded-full bg-gold/15 text-[0.65rem] font-semibold text-gold"
				aria-hidden="true">{initials(label)}</span
			>
			<span>Fleet <span class="font-medium text-foreground">{label}</span></span>
			{#if removed}<ShieldOff class="size-3.5 text-warning" aria-hidden="true" />{/if}
		</Popover.Trigger>
		<Popover.Portal>
			<Popover.Content
				align="start"
				sideOffset={6}
				class="z-50 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-md bg-popover p-1.5 text-popover-foreground shadow-md ring-1 ring-foreground/10"
			>
				<p class="mono-label px-2.5 pt-2 pb-1.5">Your fleets</p>
				<ul data-testid="fleet-chip-fleets">
					{#each list as f (f.slug)}
						<li>
							<button
								type="button"
								class="flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm hover:bg-muted/60 disabled:cursor-default"
								disabled={!!busy}
								aria-current={f.slug === current.slug ? 'true' : undefined}
								onclick={() => show(f.slug)}
							>
								<span
									class="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[0.65rem] font-semibold"
									aria-hidden="true">{initials(f.kind === 'personal' ? 'Just me' : f.name)}</span
								>
								<span class="min-w-0 flex-1">
									<span class="block truncate"
										>{f.kind === 'personal' ? 'Just me' : f.name}
										<span class="text-xs text-muted-foreground">· {roleWord(f.role)}</span></span
									>
									<span
										class="block text-xs {accessRemoved(f)
											? 'text-warning'
											: 'text-muted-foreground'}"
										>{accessRemoved(f) ? 'This Mac was taken out' : 'This Mac is in it'}</span
									>
								</span>
								{#if f.slug === current.slug}<Check
										class="size-4 text-success"
										aria-label="Shown"
									/>{/if}
							</button>
						</li>
					{/each}
				</ul>
				<a
					href="/fleet/start"
					class="flex items-center gap-2 rounded-sm px-2.5 py-2 text-sm hover:bg-muted/60"
					onclick={() => (open = false)}
					><Plus class="size-4 text-muted-foreground" aria-hidden="true" />Create or join a fleet</a
				>
				{#if team}
					<div class="mt-1 border-t border-hair pt-1">
						<p class="mono-label px-2.5 pt-2 pb-1.5">This ship works for</p>
						<ul data-testid="team-chip-teams">
							{#each team.teams as t (t.slug)}
								<li>
									<button
										type="button"
										class="flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-1.5 text-left text-sm hover:bg-muted/60 disabled:cursor-default"
										disabled={!!busy}
										aria-current={t.slug === team.team.slug ? 'true' : undefined}
										onclick={() => worksFor(t.slug)}
									>
										<span class="min-w-0 flex-1 truncate"
											>{t.name} <span class="text-xs text-muted-foreground">· {t.role}</span></span
										>
										{#if t.slug === team.team.slug}<Check
												class="size-4 text-success"
												aria-label="Chosen"
											/>{/if}
										{#if busy === `team:${t.slug}`}<span class="text-xs text-muted-foreground"
												>Saving…</span
											>{/if}
									</button>
								</li>
							{/each}
						</ul>
						<p class="px-2.5 pt-1 pb-1.5 text-xs text-muted-foreground">
							Crews search every team you’re on, and file what they learn into this one.
						</p>
						<a
							href="/fleet/knowledge"
							class="flex items-center gap-2 rounded-sm px-2.5 py-2 text-sm hover:bg-muted/60"
							onclick={() => (open = false)}
							><BookMarked class="size-4 text-muted-foreground" aria-hidden="true" />Team knowledge</a
						>
					</div>
				{/if}
				{#if error}<p class="px-2.5 pb-2 text-xs text-danger" role="alert">{error}</p>{/if}
			</Popover.Content>
		</Popover.Portal>
	</Popover.Root>
{/if}
