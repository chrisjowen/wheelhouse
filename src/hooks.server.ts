import { json, type Handle, type ServerInit } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { fleetLaterOn, getRuntime, startChatMentions } from '$lib/server/runtime';
import { cleanUploads, uploadsDir } from '$lib/server/uploads';
import { oldTaskLink } from '$lib/server/oldlinks';
import { acceptedHost, isMutating, refuseMutation, servedOrigin } from '$lib/server/session';
import { opensSetup } from '$lib/server/setup/redirect';
import { cloudSignInPending } from '$lib/server/setup/cloud';
import { featureForPath, featureSettings, fleetApi, fleetMoved } from '$lib/server/features';
import { remoteStarter } from '$lib/server/cloud/starter';
import { relayResponse } from '$lib/server/cloud/remote';
import { refuseReview, reviewRequest } from '$lib/server/cloud/review-guard';
import { refuseScreen } from '$lib/server/cloud/screen-guard';
import { screenOf } from '$lib/tv';
import { VIEW_COOKIE, VIEW_COOKIE_MAX_AGE } from '$lib/phone';
import { agentDecision, setAgentToken } from '$lib/server/agentauth';
import { resolveLocalhostNames } from '$lib/server/localhost-names';

// Start the shared collector as soon as the server boots, not on the first request,
// delete chat attachments past their keeping time, resume a configured Gateway pairing, and
// listen for the captain's first mate @mentioned in Fleet → Chat.
export const init: ServerInit = async () => {
	// A gateway at a name under localhost (`wheelhouse gateway start`'s): `wheelhouse open` does this too.
	resolveLocalhostNames();
	// `vite dev` has no running record to hold an agent token: a preview's stand-in agents
	// (`npm run preview:fleet`'s demo first mates) are given one of its own. Never a built Wheelhouse.
	if (dev && process.env.WHEELHOUSE_DEV_AGENT_TOKEN)
		setAgentToken(process.env.WHEELHOUSE_DEV_AGENT_TOKEN);
	void cleanUploads(uploadsDir(process.env));
	void remoteStarter().resume();
	await getRuntime();
	// Fleet → Chat: the captain's first mate @mentioned there gets a note (while Crew chat is on).
	startChatMentions();
};

// Wheelhouse answers loopback Hosts, and those WHEELHOUSE_ALLOWED_HOSTS names (a cloud
// IDE's forward); any other Host means a DNS-rebinding page.
// Anything that changes state must also come from the served origin with this
// launch's session token (see lib/server/session.ts), or, for the routes open to
// agents, carry the agent token instead (lib/server/agentauth.ts).
export const handle: Handle = async ({ event, resolve }) => {
	const host = event.request.headers.get('host') ?? '';
	if (!acceptedHost(host)) {
		return new Response('Misdirected request', { status: 421 });
	}
	// A TV's relay session (lib/tv.ts): only the TV's page and API, never the rest of Wheelhouse.
	const screen = screenOf(event.request.headers);
	if (screen) {
		const refused = refuseScreen(event.request, event.url);
		if (refused) return json({ error: 'not_on_tv', message: refused }, { status: 403 });
		event.locals.screen = screen;
	}
	// A fleet member's live review of a preview, relayed: only that review, never the captain's Wheelhouse.
	const review = reviewRequest(event.request);
	if (review) {
		const refused = await refuseReview(
			event.request,
			event.url,
			review,
			servedOrigin(event.request)
		);
		if (refused) return json({ message: refused }, { status: 403 });
		const flags = await featureSettings();
		const feature = featureForPath(event.url.pathname);
		if (feature && !flags[feature]) return new Response('Not found', { status: 404 });
		event.locals.fleetReview = review;
		return relayResponse(event.request, await resolve(event));
	}
	if (isMutating(event.request.method)) {
		const origin = servedOrigin(event.request);
		const agent = agentDecision(event.request, event.url.pathname, origin);
		if (agent && !agent.ok) {
			return json({ message: agent.message, captain: agent.captain }, { status: agent.status });
		}
		const refused = agent ? null : refuseMutation(event.request, origin);
		if (refused) return json({ message: refused }, { status: 403 });
	}
	const flags = await featureSettings();
	const feature = featureForPath(event.url.pathname);
	if (feature && !flags[feature]) {
		return new Response('Not found', { status: 404 });
	}
	const fleetPage = fleetMoved(event.url);
	if (fleetPage) return new Response(null, { status: 307, headers: { location: fleetPage } });
	if (fleetApi(event.url.pathname) && !(await fleetLaterOn())) {
		return Response.json(
			{ message: 'Fleet is off. Turn it on in Settings → Plugins → Fleet.' },
			{ status: 404 }
		);
	}
	// A link that picks the phone's view (lib/phone.ts): remember it, then the same page without it.
	const view = event.url.searchParams.get('view');
	if (
		(view === 'full' || view === 'simple') &&
		event.request.method === 'GET' &&
		!event.isDataRequest
	) {
		const clean = new URL(event.url);
		clean.searchParams.delete('view');
		return new Response(null, {
			status: 303,
			headers: {
				location: `${clean.pathname}${clean.search}`,
				'set-cookie': event.cookies.serialize(VIEW_COOKIE, view === 'full' ? 'full' : '', {
					path: '/',
					maxAge: view === 'full' ? VIEW_COOKIE_MAX_AGE : 0,
					sameSite: 'lax',
					httpOnly: false
				})
			}
		});
	}
	const moved = oldTaskLink(event);
	if (moved) return new Response(null, { status: 307, headers: { location: moved } });
	// No Firstmate yet, or a cloud machine's agent not signed in yet: a page opens the setup wizard instead.
	if (
		opensSetup(event.request, event.url.pathname) &&
		(!(await getRuntime()).configured || cloudSignInPending(process.env))
	) {
		return new Response(null, { status: 307, headers: { location: '/setup' } });
	}
	// Through Wheelhouse Cloud, a redirect to an address on this computer goes to it on the relay.
	return relayResponse(event.request, await resolve(event));
};
