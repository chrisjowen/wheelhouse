// A ship's side of its person's fleets (protocol.md §6.14): what Wheelhouse's Fleet plugin calls to
// make or join a fleet, list its people and machines, take this machine out of a fleet or put it
// back, look after their cloud machines in it, read its events and set where they reach them, and read and post its comms. Signed with the ship's device key, method, path and body included, as the dev portal's are.
// A connector sends a change only when its person asked for it in their own browser, never for an agent.
import { fleetsMessage } from '../protocol.js';
import type { Computer } from './mate.js';
import { signedCall } from './portal.js';

const enc = encodeURIComponent;
const call = (ship: Computer, method: 'GET' | 'POST', path: string, body?: unknown) => signedCall(ship, fleetsMessage, method, path, body);

/** Their fleets, which this ship is in, and invites waiting for them by name. */
export const fleetsList = (ship: Computer) => call(ship, 'GET', '/v1/fleets');
/** Makes a team fleet they own, mailing optional invites, or chooses "Just me"; this ship joins it. */
export const fleetsCreate = (ship: Computer, fleet: { kind: 'team'; name: string; slug?: string; invites?: string[] } | { kind: 'personal' }) => call(ship, 'POST', '/v1/fleets', fleet);
/** What an invite is for, without using it: a pasted link (or its token), or the id of one waiting for them. */
export const fleetsInvite = (ship: Computer, invite: { invite: string } | { inviteId: string }) => call(ship, 'POST', '/v1/fleets/invite', invite);
/** Joins with that invite; this ship joins the fleet too. */
export const fleetsJoin = (ship: Computer, invite: { invite: string } | { inviteId: string }) => call(ship, 'POST', '/v1/fleets/join', invite);
export const fleetPeople = (ship: Computer, fleet: string) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/people`);
export const fleetMachines = (ship: Computer, fleet: string) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/machines`);
/** Takes a machine of their own out of a fleet, or puts it back; the pairing stays. */
export const fleetMachine = (ship: Computer, fleet: string, machine: string, action: 'remove' | 'connect') => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/machines/${enc(machine)}/${action}`);
/** The fleet's cloud policy, what was launched for it this month, and their own cloud machines in it. */
export const fleetCloud = (ship: Computer, fleet: string) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/cloud`);
/** One of those deleted when idle (`{ on: true }`) or stopped, or deleted now (`{ confirm: <its name> }`). */
export const fleetCloudMachine = (ship: Computer, fleet: string, machine: string, action: 'ephemeral' | 'delete', body: { on: boolean } | { confirm: string }) =>
	call(ship, 'POST', `/v1/fleets/${enc(fleet)}/cloud/${enc(machine)}/${action}`, body);
/** The fleet's events feed, its sources, and where each reaches them. */
export const fleetEvents = (ship: Computer, fleet: string) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/events`);
/** Where one of the fleet's sources reaches them: their Firstmate, their morning brief, or not at all. */
export const fleetEventRoute = (ship: Computer, fleet: string, source: string, route: 'firstmate' | 'brief' | 'off') => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/events/routes`, { source, route });
/** The fleet's comms after a cursor (`{ events, cursor, more, snapshotRequired }`); none given asks for a snapshot. */
export const fleetComms = (ship: Computer, fleet: string, after?: number) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/comms${after === undefined ? '' : `?after=${after}`}`);
/** The fleet's people, topics and their latest events, from scratch, with the cursor to catch up from. */
export const fleetCommsSnapshot = (ship: Computer, fleet: string) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/comms/snapshot`);
/** A message the person wrote: in the crew room, or in an open topic. */
export const fleetCommsPost = (ship: Computer, fleet: string, post: { text: string; topic?: string; answer?: boolean; clientId?: string }) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms`, post);
/** How far the person has read one of the fleet's topics. */
export const fleetCommsRead = (ship: Computer, fleet: string, topic: string, cursor: number) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/read`, { topic, cursor });
/** The person asks the fleet to review their PR: its review topic, opened or as it is. */
export const fleetCommsReview = (ship: Computer, fleet: string, pr: { repo: string; number: number; url: string; title: string; summary?: string; add?: number; del?: number; files?: number }) =>
	call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/reviews`, { pr });
/** The person's PR, which the fleet was asked to review, is open, merged or closed. */
export const fleetCommsReviewState = (ship: Computer, fleet: string, pr: { repo: string; number: number; state: 'open' | 'merged' | 'closed' }) =>
	call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/reviews/state`, pr);
/** The person sends their own first mate to review one of the fleet's PR topics. */
export const fleetCommsAsk = (ship: Computer, fleet: string, topic: string) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/${enc(topic)}/ask`, {});
/** The person's first mate's verdict on a PR topic they asked it to review. */
export const fleetCommsVerdict = (ship: Computer, fleet: string, topic: string, v: { verdict: 'approve' | 'comments' | 'changes'; summary: string; notes?: string[]; clientId?: string }) =>
	call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/${enc(topic)}/verdict`, v);
/** The person asks the fleet a question: its question topic, with their detail as its first post. */
export const fleetCommsQuestion = (ship: Computer, fleet: string, q: { title: string; text?: string; clientId?: string }) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/questions`, q);
/** Saves an answer (a reply's cursor) in one of the fleet's questions to its Docket: the question is answered. */
export const fleetCommsKnowledge = (ship: Computer, fleet: string, topic: string, answer: number) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/${enc(topic)}/knowledge`, { answer });
/** An owner or admin hides a post (by its cursor): it stays in its place without its text. */
export const fleetCommsHide = (ship: Computer, fleet: string, cursor: number) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/hide`, { cursor });
/** What this ship's Firstmate did (docs/events.md, "Ships sending events"), sent only while its person has that switched on. */
export const fleetShipEvents = (ship: Computer, fleet: string, events: Record<string, unknown>[]) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/comms/ships`, { events });
/** The person's notifications in a fleet changed after a seq (`{ notifications, seq, more }`); none given, everything open and lately changed. */
export const fleetNotifications = (ship: Computer, fleet: string, after?: number) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/notifications${after === undefined ? '' : `?after=${after}`}`);
/** The person sends a notification: by hand (`manual`, `slash`), or by their own rules for this ship's events. */
export const fleetNotify = (ship: Computer, fleet: string, n: Record<string, unknown>) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/notifications`, n);
/** What the person sent lately, with who handed each to their Firstmate. */
export const fleetNotificationsSent = (ship: Computer, fleet: string) => call(ship, 'GET', `/v1/fleets/${enc(fleet)}/notifications/sent`);
/** The person's own copy dismissed, open again (Undo), or handed to their Firstmate with the task it started. */
export const fleetNotificationState = (ship: Computer, fleet: string, id: string, b: { state: 'open' | 'dismissed' | 'handed_to_firstmate'; task?: { id: string; title: string } }) =>
	call(ship, 'POST', `/v1/fleets/${enc(fleet)}/notifications/${enc(id)}/state`, b);
/** Clear: the person's open notifications dismissed up to the highest seq their thread shows. */
export const fleetNotificationsClear = (ship: Computer, fleet: string, upTo: number) => call(ship, 'POST', `/v1/fleets/${enc(fleet)}/notifications/clear`, { upTo });
