import { json } from '@sveltejs/kit';
import { cloudSettings, localFleet } from '$lib/server/cloud/local';
import { localFleetView } from '$lib/server/cloud/page';
import { disconnect, pairingKey } from '$lib/server/cloud/pairing';
import { REMOTES_LOCAL_ONLY, viaRelay } from '$lib/server/cloud/remote';
import { addGateway, editGateway, removeGateway, switchGateway } from '$lib/server/cloud/gateways';
import { remoteStarter } from '$lib/server/cloud/starter';
import { NO_STORE, readJson } from '$lib/server/http';
import { forgetFleets } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

const MAX_REQUEST_BYTES = 4 * 1024;

const relayed = () => json({ message: REMOTES_LOCAL_ONLY }, { status: 403, headers: NO_STORE });

/**
 * The fleet this ship is in, for Fleet → Remotes: the pairing, the fleet, the
 * captain's role there and what this ship may use. Never the key. Only on this
 * computer: never through the gateway (REMOTES_LOCAL_ONLY).
 */
export const GET: RequestHandler = async ({ request }) => {
	if (viaRelay(request)) return relayed();
	return json(await localFleetView(), { headers: NO_STORE });
};

/**
 * Change it: `{ action }` where action is
 *   redeem   connect this ship with a one-time pairing key from the gateway in use (`key`),
 *            leaving remote access off until Start on Remote control; answers `joined`, the
 *            fleets the key joined (a key from a fleet invite's welcome page joins that fleet)
 *   choose   use a saved gateway (`id`) as this ship's gateway, before it has connected
 *   join     pair this ship with the gateway in use by a code to approve there (the older way)
 *   cancel   stop a Join waiting for approval
 *   check    ask the gateway again now
 *   leave    revoke this ship on the gateway in use, delete its key and forget its fleet
 *   add      save another gateway: `name`, `gateway` (its address)
 *   edit     rename a saved gateway or change its address: `id`, `name`, `gateway`
 *   remove   forget a saved gateway not in use, revoking its pairing there: `id`
 *   switch   use another saved gateway (`id`): the one in use stops and keeps its pairing,
 *            and the chosen one joins at once when it has a pairing, else waits for Connect
 * Origin and session token are checked in hooks.server.ts; captain-only (agentauth.ts).
 */
export const POST: RequestHandler = async ({ request }) => {
	if (viaRelay(request)) return relayed();
	const read = await readJson(request, MAX_REQUEST_BYTES);
	if (!read.ok) return read.response;
	const { action, gateway, name, id, key } = read.body;
	const settings = cloudSettings();
	const starter = remoteStarter();
	const refuse = (message: string, status = 400) =>
		json({ message }, { status, headers: NO_STORE });
	switch (action) {
		case 'redeem': {
			const pairing = pairingKey(key);
			if (!pairing) return refuse('Paste the whole pairing key the gateway gave you.');
			const r = await starter.redeem(pairing);
			if (!r.ok) {
				return json(
					{ message: r.error, view: await localFleetView({ wait: false }) },
					{ status: 502, headers: NO_STORE }
				);
			}
			return json(
				{ view: await localFleetView(), note: null, joined: r.joined },
				{ headers: NO_STORE }
			);
		}
		case 'choose': {
			const { settings: current } = await settings.read();
			if (typeof id !== 'string' || !current.gateways.some((g) => g.id === id))
				return refuse('Choose one of the saved gateways.');
			if (id !== current.activeId) {
				if (starter.pairingInFlight) return refuse('Cancel the Join in progress first.', 409);
				const r = await switchGateway(settings, id);
				if (!r.ok) return refuse(r.error, r.status);
				starter.clear();
				await localFleet().forget();
			}
			await settings.update((x) => (x.gatewayChosen = true));
			break;
		}
		case 'join': {
			const { settings: current } = await settings.read();
			if (current.device && (await settings.findKey())) {
				return refuse('This ship is already in a fleet. Leave it before joining another.', 409);
			}
			starter.clear();
			const r = await starter.join();
			if (!r.ok) {
				return json(
					{ message: r.error, view: await localFleetView({ wait: false }) },
					{ status: 502, headers: NO_STORE }
				);
			}
			break;
		}
		case 'add':
		case 'edit':
		case 'remove':
		case 'switch': {
			if ((action === 'remove' || action === 'switch') && starter.pairingInFlight)
				return refuse('Cancel the Join in progress first.', 409);
			const r =
				action === 'add'
					? await addGateway(settings, { name, gateway })
					: action === 'edit'
						? await editGateway(settings, { id, name, gateway }, starter.pairingInFlight)
						: action === 'remove'
							? await removeGateway(settings, id)
							: await switchGateway(settings, id);
			if (!r.ok) return refuse(r.error, r.status);
			if (action === 'switch') {
				starter.clear();
				await localFleet().forget();
				// A gateway without a pairing here waits for Connect and a pairing key from it.
				await settings.update((x) => (x.gatewayChosen = true));
				return json({ view: await localFleetView(), note: null }, { headers: NO_STORE });
			}
			return json(
				{ view: await localFleetView({ wait: false }), note: r.note ?? null },
				{ headers: NO_STORE }
			);
		}
		case 'cancel':
			if (starter.pairingInFlight) await starter.stop();
			starter.clear();
			break;
		case 'check':
			// The fleets the Fleet plugin keeps are asked for again too.
			await forgetFleets();
			return json(
				{ view: await localFleetView({ force: true }), note: null },
				{ headers: NO_STORE }
			);
		case 'leave': {
			if (starter.pairingInFlight) await starter.stop();
			const r = await disconnect(settings);
			await localFleet().forget();
			starter.clear();
			if (r.error) {
				return json(
					{
						view: await localFleetView({ wait: false }),
						note: `This ship’s key was deleted here, but the gateway could not be told (${r.error}). Remove it from the gateway’s list of machines too.`
					},
					{ headers: NO_STORE }
				);
			}
			break;
		}
		default:
			return refuse(
				'action must be redeem, choose, join, cancel, check, leave, add, edit, remove or switch.'
			);
	}
	return json({ view: await localFleetView({ wait: false }), note: null }, { headers: NO_STORE });
};
