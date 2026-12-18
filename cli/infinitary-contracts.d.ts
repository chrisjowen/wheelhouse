/**
 * The one type the Infinitary Fleet panel's data layer (infinitary/fleet-panel/fleet.ts) takes from
 * Infinitary's `@infinitary/contracts`, which only Infinitary's panel compiler provides, so its
 * tests (fleet-panel.test.ts) type-check here.
 */
declare module '@infinitary/contracts' {
	export type PanelIntegrations = {
		list: () => Promise<Record<string, unknown>[]>;
		show: (name: string) => Promise<Record<string, unknown> | { text: string }>;
		call: (
			name: string,
			action: string,
			input?: unknown
		) => Promise<{ text: string; refused?: 'refused' | 'invalid' }>;
		on: (
			name: string,
			event: string,
			listener: (items: { id: string; summary: string }[]) => void
		) => () => void;
	};
}
