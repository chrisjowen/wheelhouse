# Vendored from Fleetyard

`fleet-comms.js` and `fleet-comms.css` are Fleetyard's `<fleet-comms>` element, and `fleet-chat.js` and
`fleet-chat.css` its `<fleet-chat>` element, copied unchanged from the gateway's
[`static/`](../../../../packages/gateway/static) (its
[`docs/fleet-comms-element.md`](../../../../packages/gateway/docs/fleet-comms-element.md) says how they are
vendored). `index.js`, Wheelhouse's own, is the plugin's UI bundle: it loads both. Fleet → Comms draws
`<fleet-comms>` and Fleet → Chat `<fleet-chat>`, so Wheelhouse and Fleetyard show a fleet's comms and chat
the same way.

|         |                                                                                    |
| ------- | ---------------------------------------------------------------------------------- |
| Element | `FLEET_COMMS_VERSION` 1.4.0, `FLEET_CHAT_VERSION` 1.0.0, comms wire version 1      |
| From    | wheelhouse-cloud `fm/fy-crew-chat-gw` (the crew chat contract, before its release) |

To update: copy the four files again from `packages/gateway/static`, unchanged, and update this table.
Don't edit them here; a change goes to the gateway's copy first.
