<script lang="ts">
	import { BookMarked, Check, Plus, ShieldOff } from '@lucide/svelte';
	import { Popover } from 'bits-ui';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { knowledgeChange } from '$lib/client/fleet';
	import { lookAtFleet } from '$lib/client/fleets';
	import { FLEET_FIRST_VERSION } from '$lib/fleet';
	import { accessRemoved, initials, roleWord, type FleetsView } from '$lib/fleets';

	/**
	 * The header's fleet switcher (the Fleet plugin's), on every page and every screen: the one
	 * place the captain selects a fleet, or none. Every Fleet page, the chat's `@` mentions,
	 * alerts and ship events use the fleet selected here, never asking again (the fleet cookie,
	 * lib/fleets.ts). Before this Mac is connected it says so and opens Fleet; connected, it
	 * opens the switcher: the captain's team fleets and whether this Mac is in each, No fleet,
	 * and a way to make or join another; past Fleet's first version, the team this ship works
	 * for too, whose knowledge Firstmate and its crews use and file into. `fleets` is null, or
	 * has no list, while the fleets have not been read (a slow gateway, or one without them).
	 */
	interface ChipTeam {
		slug: string;
		name: string;
		role: string;
	}
	let {
		fleets,
		connected,
		team = null
	}: {
		fleets: FleetsView | null;
		connected: boolean;
		team?: { team: ChipTeam; teams: ChipTeam[] } | null;
	} = $props();

	let open = $state(false);
	let busy = $state<string | null>(null);
	let error = $state('');

	const list = $derived(fleets?.list?.fleets ?? []);
	const current = $derived(fleets?.current ?? null);
	const removed = $derived(accessRemoved(current));
	const label = $derived(current ? current.name : list.length ? 'none' : 'none yet');
	/** Where Create and Join are: the Bridge's Gateway & fleets tab, else the journey's step 2. */
	const createJoin = FLEET_FIRST_VERSION ? '/fleet?tab=gateway' : '/fleet/start';
	const pill =
		'flex h-8 min-w-0 shrink items-center gap-2 rounded-full border bg-card/60 py-1 pr-3 text-sm text-muted-foreground hover:bg-muted/60 max-md:h-9 max-md:max-w-40 md:max-w-72';

	async function select(slug: string | null) {
		if (slug !== (current?.slug ?? null)) {
			busy = slug ?? 'none';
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

{#if !fleets?.list}
	<a
		href="/fleet"
		class="{pill} border-border pl-3"
		aria-label="Fleet: {connected
			? 'connected to the Gateway'
			: 'not connected'}. Open the Fleet overview."
		data-testid="team-chip"
		data-connected={connected}
	>
		<span
			class="size-2 shrink-0 rounded-full {connected ? 'bg-success' : 'bg-muted-foreground'}"
			aria-hidden="true"
		></span>
		<span class="truncate"
			><span class="max-sm:sr-only">Fleet ·&nbsp;</span><span class="text-foreground"
				>{connected ? 'connected' : 'not connected'}</span
			></span
		>
	</a>
{:else}
	<Popover.Root bind:open>
		<Popover.Trigger
			class="{pill} cursor-pointer pl-1 {current ? 'border-border' : 'border-dashed border-border'}"
			aria-label="Fleet: {label}{removed ? ', this Mac is out of it' : ''}. Select a fleet."
			data-testid="team-chip"
			data-connected="true"
			data-fleet={current?.slug ?? ''}
		>
			<span
				class="grid size-6 shrink-0 place-items-center rounded-full text-[0.65rem] font-semibold {current
					? 'bg-gold/15 text-gold'
					: 'bg-muted text-muted-foreground'}"
				aria-hidden="true">{current ? initials(current.name) : '–'}</span
			>
			<span class="truncate"
				><span class="max-sm:sr-only">Fleet ·&nbsp;</span><span
					class={current ? 'font-medium text-foreground' : 'text-foreground'}>{label}</span
				></span
			>
			{#if removed}<ShieldOff class="size-3.5 shrink-0 text-warning" aria-hidden="true" />{/if}
		</Popover.Trigger>
		<Popover.Portal>
			<Popover.Content
				align="start"
				sideOffset={6}
				class="z-50 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-md bg-popover p-1.5 text-popover-foreground shadow-md ring-1 ring-foreground/10"
				data-testid="fleet-switcher"
			>
				<p class="mono-label px-2.5 pt-2 pb-1.5">Your fleets</p>
				{#if list.length}
					<ul data-testid="fleet-chip-fleets">
						{#each list as f (f.slug)}
							<li>
								<button
									type="button"
									class="flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm hover:bg-muted/60 disabled:cursor-default"
									disabled={!!busy}
									aria-current={f.slug === current?.slug ? 'true' : undefined}
									data-fleet-option={f.slug}
									onclick={() => select(f.slug)}
								>
									<span
										class="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[0.65rem] font-semibold"
										aria-hidden="true">{initials(f.name)}</span
									>
									<span class="min-w-0 flex-1">
										<span class="block truncate"
											>{f.name}
											<span class="text-xs text-muted-foreground">· {roleWord(f.role)}</span></span
										>
										<span
											class="block text-xs {accessRemoved(f)
												? 'text-warning'
												: 'text-muted-foreground'}"
											>{accessRemoved(f) ? 'This Mac was taken out' : 'This Mac is in it'}</span
										>
									</span>
									{#if f.slug === current?.slug}<Check
											class="size-4 text-success"
											aria-label="Selected"
										/>{/if}
								</button>
							</li>
						{/each}
						<li>
							<button
								type="button"
								class="flex w-full cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-sm hover:bg-muted/60 disabled:cursor-default"
								disabled={!!busy}
								aria-current={!current ? 'true' : undefined}
								data-fleet-option=""
								onclick={() => select(null)}
							>
								<span
									class="grid size-6 shrink-0 place-items-center rounded-full border border-dashed text-[0.65rem] text-muted-foreground"
									aria-hidden="true">–</span
								>
								<span class="min-w-0 flex-1">
									<span class="block">No fleet</span>
									<span class="block text-xs text-muted-foreground"
										>Nothing goes to a fleet until you select one</span
									>
								</span>
								{#if !current}<Check class="size-4 text-success" aria-label="Selected" />{/if}
							</button>
						</li>
					</ul>
				{:else}
					<p class="px-2.5 pb-2 text-sm text-muted-foreground">You’re in no fleet yet.</p>
				{/if}
				<a
					href={createJoin}
					class="mt-1 flex items-center gap-2 rounded-sm border-t border-hair px-2.5 py-2 text-sm hover:bg-muted/60"
					onclick={() => (open = false)}
					data-testid="fleet-chip-create"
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
