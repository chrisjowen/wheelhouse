// The Fleet plugin's UI bundle: Fleetyard's own elements, vendored unchanged beside this file
// (VENDORED.md). Fleet → Comms draws <fleet-comms>; Fleet → Chat draws <fleet-chat>. Each
// defines its tag once and links its own stylesheet from beside its script.
export * from './fleet-comms.js';
export { FLEET_CHAT_VERSION, FleetChat } from './fleet-chat.js';
