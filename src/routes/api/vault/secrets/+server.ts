import { json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { getRuntime } from '$lib/server/runtime';
import type { VaultSecret, VaultStatus } from '$lib/vault';
import type { RequestHandler } from './$types';

/** What the simple phone view's Vault screen lists (lib/phone.ts). */
export interface VaultList {
	status: VaultStatus;
	secrets: VaultSecret[];
	/** The projects a secret can be granted to. */
	projects: string[];
	/** Why the secrets couldn't be read, or null. */
	problem: string | null;
}

/**
 * The vault by name for the simple phone view: every secret, the projects it is
 * granted to and when it was set and last used, the projects it could be granted
 * to, and whether a value can be stored here. Names and dates only, read with
 * `wh-vault list`, which reads no value; changes go to POST /api/vault.
 */
export const GET: RequestHandler = async () => {
	const runtime = await getRuntime();
	if (!runtime.configured)
		return json({ message: runtime.error }, { status: 503, headers: NO_STORE });
	const [status, list] = await Promise.all([runtime.vault.status(), runtime.vault.list()]);
	const body: VaultList = {
		status,
		secrets: list.ok ? list.secrets : [],
		projects: runtime.collector
			.getFleet()
			.projects.map((p) => p.id)
			.sort(),
		problem: list.ok ? null : list.message
	};
	return json(body, { headers: NO_STORE });
};
