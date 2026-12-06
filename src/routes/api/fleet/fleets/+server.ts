import { json, type Cookies } from '@sveltejs/kit';
import { FLEET_COOKIE } from '$lib/fleets';
import { fleetsRequest } from '$lib/server/cloud/fleets';
import { NO_STORE, readJson } from '$lib/server/http';
import { fleetCloud, forgetFleets } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

const MAX_REQUEST_BYTES = 16 * 1024;

const refuse = (message: string, status: number) =>
	json({ message, code: null, manage: null }, { status, headers: NO_STORE });

/** The fleet the pages show from now on: the one just made or joined. */
function lookAt(cookies: Cookies, slug: string) {
	cookies.set(FLEET_COOKIE, slug, {
		path: '/',
		httpOnly: false,
		sameSite: 'lax',
		secure: false,
		maxAge: 60 * 60 * 24 * 365
	});
}

/**
 * The captain's fleets through this Mac's pairing (the Fleet plugin's `cloud` capability,
 * wheelhouse-cloud docs/protocol.md §6.14), for Fleet's pages: `GET ?path=/v1/fleets…`
 * reads, checked and trimmed. Not there while Fleet is off.
 */
export const GET: RequestHandler = async ({ url }) => {
	const cloud = await fleetCloud();
	if (!cloud) return refuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404);
	const path = url.searchParams.get('path') ?? '';
	if (!fleetsRequest('GET', path))
		return refuse('That is not one of Fleetyard’s fleet reads.', 404);
	const got = await cloud.ask('GET', path);
	return got.ok
		? json(got.value, { headers: NO_STORE })
		: json(got, { status: got.status || 502, headers: NO_STORE });
};

/**
 * A change the captain asked for here, in their own browser: `{ path, body }`, one of
 * making a fleet (`/v1/fleets`), looking up or using an invite (`/v1/fleets/invite`,
 * `/v1/fleets/join`), or taking a machine of theirs out of a fleet or putting it back
 * (`/v1/fleets/<slug>/machines/<id>/remove|connect`). Origin and session token are
 * checked in hooks.server.ts, so it is the captain's browser session: never an agent or
 * a crew (captain-only, agentauth.ts), as protocol.md §6.14 requires. A fleet made or
 * joined is the one the pages show next.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const cloud = await fleetCloud();
	if (!cloud) return refuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404);
	const read = await readJson(request, MAX_REQUEST_BYTES);
	if (!read.ok) return read.response;
	const path = typeof read.body.path === 'string' ? read.body.path : '';
	if (!fleetsRequest('POST', path))
		return refuse('That is not one of Fleetyard’s fleet changes.', 404);
	const got = await cloud.ask<Record<string, unknown>>('POST', path, read.body.body ?? {});
	if (!got.ok) return json(got, { status: got.status || 502, headers: NO_STORE });
	await forgetFleets();
	const fleet = (got.value as { fleet?: { slug?: string } }).fleet;
	if ((path === '/v1/fleets' || path === '/v1/fleets/join') && fleet?.slug)
		lookAt(cookies, fleet.slug);
	return json(got.value, { headers: NO_STORE });
};
