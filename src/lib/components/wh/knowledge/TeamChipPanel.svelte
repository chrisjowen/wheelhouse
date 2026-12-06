<script lang="ts">
	import { page } from '$app/state';
	import TeamChip from './TeamChip.svelte';

	/**
	 * The Fleet plugin's header indicator (`fleet/team-chip`): the team chip, while this ship
	 * reaches a team's knowledge. The team comes from the root layout (knowledgeTeam), which
	 * reads it only while Fleet is on; the entry itself says only that Fleet is, so the panel
	 * reads neither its data nor its entry.
	 */
	interface ChipTeam {
		slug: string;
		name: string;
		role: string;
	}
	const chip = $derived(
		(page.data.knowledgeTeam as { team: ChipTeam; teams: ChipTeam[] } | null | undefined) ?? null
	);
</script>

{#if chip}<TeamChip team={chip.team} teams={chip.teams} />{/if}
