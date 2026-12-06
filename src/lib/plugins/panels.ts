import type { Component } from 'svelte';
import TeamChipPanel from '$lib/components/wh/knowledge/TeamChipPanel.svelte';
import VaultPanel from '$lib/components/wh/vault/VaultPanel.svelte';
import type { SlotEntry } from './types';

/**
 * Svelte panels Wheelhouse draws for compiled-in plugins and plugins bundled
 * with it, keyed by the `render.component` name their contributions use. A
 * panel receives its provider's value as `data`. A name missing here renders a
 * plain notice.
 */
export type Panel = Component<{ data: unknown; entry: SlotEntry }>;

export const PANELS: Record<string, Panel> = {
	'vault/overview': VaultPanel as Panel,
	// Draws from the root layout's data, so it takes no props of its own.
	'fleet/team-chip': TeamChipPanel as unknown as Panel
};

/** The Fleet plugin's team chip, which keeps its place beside the home's name in the header. */
export const TEAM_CHIP = 'fleet/team-chip';
