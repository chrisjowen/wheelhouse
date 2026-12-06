<script lang="ts">
	import { page } from '$app/state';
	import type { FleetsView } from '$lib/fleets';
	import FleetChip from './FleetChip.svelte';
	import TeamChip from './TeamChip.svelte';

	/**
	 * The Fleet plugin's header indicator (`fleet/team-chip`): the fleet chip, with the fleet
	 * the captain is looking at and the team this ship works for. Both come from the root
	 * layout (fleetChip, knowledgeTeam), read only while Fleet is on; the entry itself says
	 * only that Fleet is, so the panel reads neither its data nor its entry. A gateway
	 * without the fleets API keeps the team chip alone.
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

{#if fleets && (fleets.list || !fleets.paired)}
	<FleetChip {fleets} {team} />
{:else if team}
	<TeamChip team={team.team} teams={team.teams} />
{/if}
