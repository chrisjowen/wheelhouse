// A ship's side of its teams' dev portals (protocol.md §6.12): requests signed with the ship's device
// key, method, path and body included. `whc-connector portal` uses it, and so can a crew on the ship:
// it is how facts reach the team's Docket with the ship's person stamped on them.
import crypto from 'node:crypto';
import http from 'node:http';
import { b64u, portalMessage, sign } from '../protocol.js';
import { localhostLookup } from './connector.js';
import type { Computer } from './mate.js';

/** The gateway said no: `code` says why, `problems` which facts were refused, for a push, and `detail` anything else it sent (such as `filed`/`failed` when a push stopped partway through). */
export class PortalError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly problems?: { fact?: number; id?: string; field: string; message: string }[],
		readonly detail?: Record<string, unknown>
	) {
		super(message);
	}
}

/** One signed call to the dev portal API: GET for reads, POST with a body to file facts. */
export function portalCall(ship: Computer, method: 'GET' | 'POST', pathAndQuery: string, body?: unknown): Promise<Record<string, unknown>> {
	return signedCall(ship, portalMessage, method, pathAndQuery, body);
}

/**
 * One request signed with the ship's device key over who, when, the method, the path and the body's
 * SHA-256, as the dev portal (protocol.md §6.12) and fleets (§6.14) APIs take them; `message` is the
 * API's own context. Answers the JSON of a 2xx, else throws PortalError.
 */
export async function signedCall(
	ship: Computer,
	message: (deviceId: string, ts: number, nonce: string, method: string, pathAndQuery: string, bodySha256: string) => string,
	method: 'GET' | 'POST',
	pathAndQuery: string,
	body?: unknown
): Promise<Record<string, unknown>> {
	const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
	const ts = Date.now();
	const nonce = b64u(crypto.randomBytes(18));
	const sha = crypto.createHash('sha256').update(payload).digest('base64url');
	const headers: Record<string, string | number> = {
		'x-whc-device': ship.deviceId,
		'x-whc-ts': String(ts),
		'x-whc-nonce': nonce,
		'x-whc-sig': sign(ship.privateKey, message(ship.deviceId, ts, nonce, method, pathAndQuery, sha)),
		accept: 'application/json'
	};
	if (body !== undefined) Object.assign(headers, { 'content-type': 'application/json', 'content-length': payload.length });
	const url = new URL(pathAndQuery, ship.gateway);
	const mod = url.protocol === 'https:' ? await import('node:https') : http;
	const { status, data } = await new Promise<{ status: number; data: Record<string, unknown> }>((resolve, reject) => {
		const req = mod.request(url, { method, headers, lookup: ship.lookup ?? localhostLookup }, (res) => {
			const chunks: Buffer[] = [];
			res.on('data', (c: Buffer) => chunks.push(c));
			res.on('end', () => {
				let data: Record<string, unknown> = {};
				try {
					data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
				} catch {
					data = {};
				}
				resolve({ status: res.statusCode ?? 0, data });
			});
		});
		req.on('error', reject);
		req.end(payload);
	});
	if (status < 200 || status > 299) {
		const { error, message, problems, ...detail } = data;
		throw new PortalError(status, String(error ?? 'error'), String(message ?? `the gateway answered ${status}`), Array.isArray(problems) ? (problems as never) : undefined, detail);
	}
	return data;
}

const enc = encodeURIComponent;

export const portalTeams = (ship: Computer) => portalCall(ship, 'GET', '/v1/portal');
export const portalOverview = (ship: Computer, team: string) => portalCall(ship, 'GET', `/v1/portal/teams/${enc(team)}`);
export const portalRecord = (ship: Computer, team: string, id: string) => portalCall(ship, 'GET', `/v1/portal/teams/${enc(team)}/records/${enc(id)}`);
export const portalAsk = (ship: Computer, team: string, q: string) => portalCall(ship, 'GET', `/v1/portal/teams/${enc(team)}/ask?q=${enc(q)}`);
/** Files facts (src/teams/facts.ts) for `writer`, the crew filing them, such as "firstmate (claude-code)". */
export const portalFile = (ship: Computer, team: string, writer: string, facts: unknown[]) => portalCall(ship, 'POST', `/v1/portal/teams/${enc(team)}/facts`, { schema: 'fleetyard-facts.v1', writer, facts });

// Reviews between ships (docs/teams.md, "Reviews between ships"): the team's board, one PR, a crew
// asking for a review of its PR, and a reviewer taking, releasing or suggesting one.
export const portalReviews = (ship: Computer, team: string) => portalCall(ship, 'GET', `/v1/portal/teams/${enc(team)}/reviews`);
export const portalReview = (ship: Computer, team: string, id: string) => portalCall(ship, 'GET', `/v1/portal/teams/${enc(team)}/reviews/${enc(id)}`);
export const portalPassage = (ship: Computer, team: string) => portalCall(ship, 'GET', `/v1/portal/teams/${enc(team)}/passage`);
/** Asks the team to review a PR, or updates the ship's own request: `{ writer, pr: { repo, number, url, title, summary?, state? }, touches, checks }`. */
export const portalRequestReview = (ship: Computer, team: string, request: Record<string, unknown>) =>
	portalCall(ship, 'POST', `/v1/portal/teams/${enc(team)}/reviews`, { schema: 'fleetyard-reviews.v1', ...request });
export const portalReviewAction = (ship: Computer, team: string, id: string, action: 'take' | 'release' | 'state' | 'suggest', body: Record<string, unknown> = {}) =>
	portalCall(ship, 'POST', `/v1/portal/teams/${enc(team)}/reviews/${enc(id)}/${action}`, body);
