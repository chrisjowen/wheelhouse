// The parts of the app a gateway holds back as coming soon (WHC_COMING_SOON, config.ts): each one's
// pages show what it will be and nothing else, to everyone but the gateway's admins.
import { BRAND } from '../brand.js';
import type { SoonArea } from '../config.js';
import { html, type Html } from './html.js';
import { SOON } from './onboarding.js';

const AREAS: Record<SoonArea, { title: string; text: string; will: string[] }> = {
	teams: {
		title: 'Teams',
		text: 'Work with other people’s ships as one team.',
		will: ['Teams you make and invite people to', 'Team knowledge your crews file and read, in a dev portal', 'Reviews between ships, held to the team’s must-have steps', 'Team chat over what the team knows']
	},
	events: {
		title: 'Events',
		text: 'Events and hails from the tools you use, delivered to your ships.',
		will: ['Event sources, each with its own address to send events to', 'Hails that wait for a ship until it is back', 'Ships telling the rest of the fleet when a task lands']
	},
	billing: {
		title: 'Billing',
		text: 'Plans and billing for what we run for you.',
		will: ['Plans for teams and companies', 'Hosted machines, paid for as you use them']
	}
};

/** Each area's pages, by path: fleets and joining one are made of teams, so they are held back with them. */
const PATHS: Record<SoonArea, string[]> = { teams: ['/teams', '/fleets', '/join'], events: ['/events'], billing: ['/billing'] };

/** The area a path belongs to, when it is one of the ones held back. */
export function soonArea(held: ReadonlySet<SoonArea>, path: string): SoonArea | undefined {
	for (const area of held) if (PATHS[area].some((base) => path === base || path.startsWith(`${base}/`))) return area;
	return undefined;
}

/** An area's page while it is coming soon: what it will do, and what works today. */
export function soonPage(area: SoonArea, brandName: string): Html {
	const a = AREAS[area];
	return html`<section class="surface pad soon-page" data-coming-soon="${area}">
		<p class="eyebrow">${SOON}</p>
		<h1>${a.title} <em>coming soon</em></h1>
		<p class="lede">${a.text} It isn’t open on ${brandName} yet.</p>
		<ul>${a.will.map((w) => html`<li>${w}</li>`)}</ul>
		<p>Today, ${brandName} connects you to ${BRAND.app} on your own computers: pair one and open it from any browser or your phone.</p>
		<div class="actions"><a class="button primary" href="/machines">Your machines</a><a class="button" href="/local">Pair a computer</a></div>
	</section>`;
}
