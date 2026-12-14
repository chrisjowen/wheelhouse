// Docket Cloud at a former address (docs/teams.md, "Docket Cloud"): when WHC_DOCKET_URL still names a host
// that now redirects its API to another origin, fetch would follow and drop the Authorization header on the
// way, so Docket refused every call as "This master key is not valid for this organisation" and the portal
// blamed the key. Fleetyard never sends a key on to another address: it stops at the redirect and says where
// Docket Cloud has gone, and that is not a bad key, so nobody re-keys over it.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DocketCloud, DocketError } from '../src/teams/docket.js';

let former: http.Server, current: http.Server;
let formerUrl: string, currentUrl: string;
/** What reached the new address, and whether it carried a key. */
const reached: { path: string; bearer: boolean }[] = [];

async function listen(server: http.Server) {
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
	// Docket Cloud at its new address: refuses a call that comes without a key, as Docket does.
	current = http.createServer((req, res) => {
		reached.push({ path: req.url ?? '', bearer: !!req.headers.authorization });
		res.writeHead(401, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ error: 'invalid_token', error_description: 'This master key is not valid for this organisation.' }));
	});
	currentUrl = await listen(current);
	// The former address: MCP stays in place, everything else moves on, as a Docket that moved to a new host does.
	former = http.createServer((req, res) => {
		if (req.url?.startsWith('/mcp/')) {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: { matches: [] } } }));
			return;
		}
		res.writeHead(req.method === 'GET' ? 301 : 308, { location: `${currentUrl}${req.url}` });
		res.end();
	});
	formerUrl = await listen(former);
});

afterAll(async () => {
	await Promise.all([former, current].map((s) => new Promise((resolve) => s?.close(resolve))));
});

const docket = () => new DocketCloud({ url: formerUrl, org: 'fleetyard', masterKey: 'dmk_test' });

async function refusal(call: Promise<unknown>): Promise<DocketError> {
	const err = await call.then(
		() => undefined,
		(e: unknown) => e
	);
	expect(err).toBeInstanceOf(DocketError);
	return err as DocketError;
}

describe('Docket Cloud at a former address', () => {
	it('says where Docket Cloud moved to instead of blaming the master key, and sends the key nowhere else', async () => {
		reached.length = 0;
		const err = await refusal(docket().issueKey('team-db', 'Gateway dev portal (alpha)', 'docket:read'));
		expect(err.code).toBe('moved');
		expect(err.message).toContain(currentUrl);
		expect(err.message).toContain('WHC_DOCKET_URL');
		expect(err.message).not.toContain('master key is not valid');
		expect(err.message).not.toContain('dmk_test');
		// Not a refused key: the portal must not re-key over it.
		expect(err.badKey).toBe(false);
		expect(reached).toEqual([]);
	});

	it('does the same for a team’s documents read with its own key', async () => {
		reached.length = 0;
		const err = await refusal(docket().documents('team-db', 'dk_read'));
		expect(err.code).toBe('moved');
		expect(err.badKey).toBe(false);
		expect(reached).toEqual([]);
	});

	it('still reads MCP, which stays at the former address', async () => {
		expect(await docket().search('team-db', 'dk_read', 'payments')).toEqual([]);
	});
});
