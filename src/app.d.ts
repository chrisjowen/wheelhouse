// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		interface Error {
			message: string;
			/** Where to go about it, such as the switch that turns a plugin's pages back on. */
			action?: { label: string; href: string };
		}
		interface Locals {
			/**
			 * A fleet member's review relay session (lib/fleetreview.ts): set by
			 * hooks.server.ts from the connector's stamp, once it is checked.
			 */
			fleetReview?: import('$lib/server/cloud/review-guard').FleetReviewer;
			/**
			 * A TV's relay session (lib/tv.ts): set by hooks.server.ts from the
			 * connector's stamp, once the request is checked against the screen grant.
			 */
			screen?: import('$lib/tv').Screen;
		}
		interface PageState {
			/** The phone's menu drawer is open (lib/client/navdrawer.svelte.ts). */
			navDrawer?: boolean;
		}
	}
}

export {};
