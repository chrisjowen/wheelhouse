<script lang="ts">
	import { page } from '$app/state';
	import { FLEET_FIRST_VERSION } from '$lib/fleet';
	import type { FleetsView } from '$lib/fleets';
	import FleetConnectionChip from '../fleet/FleetConnectionChip.svelte';
	import FleetChip from './FleetChip.svelte';
	import TeamChip from './TeamChip.svelte';

	/**
	 * The Fleet plugin's header indicator (`fleet/team-chip`): the fleet chip, with the fleet
	 * the captain is looking at and the team this ship works for. Both come from the root
	 * layout (fleetChip, knowledgeTeam), read only while Fleet is on; the entry itself says
	 * only that Fleet is, so the panel reads neither its data nor its entry. A gateway
	 * without the fleets API keeps the team chip alone. In Fleet's first version it is the
	 * connection chip alone: connected or not, and the fleets the captain is in.
	 */
	interface ChipTeam {
		slug: string;
		name: string;
		role: string;
	}
	const fleets = $derived((page.data.fleetChip as FleetsView | null | undefined) ?? null);
	const team = $derived(
		(page.data.knowledgeTeam as { team: ChipTeam; teams: ChipTeam[] } | null | undefined) ?? null
	);
</script>

{#if FLEET_FIRST_VERSION}
	<FleetConnectionChip
		connected={fleets?.paired ?? !!page.data.fleetJoined}
		names={fleets?.list
			? fleets.list.fleets.map((f) => (f.kind === 'personal' ? 'Just me' : f.name))
			: null}
	/>
{:else if fleets && (fleets.list || !fleets.paired)}
	<FleetChip {fleets} {team} />
{:else if team}
	<TeamChip team={team.team} teams={team.teams} />
{/if}
