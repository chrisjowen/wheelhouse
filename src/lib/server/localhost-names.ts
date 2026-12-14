import dns from 'node:dns';

/**
 * Names under `localhost` (such as `cloud.localhost`, the gateway
 * `wheelhouse gateway start` runs, and its relay hosts) are this computer
 * (RFC 6761 §6.3). Browsers resolve them so themselves; macOS's resolver, and
 * so Node, does not. Once installed, every lookup in this process (fetch,
 * http, WebSockets) resolves them as `localhost`. Other names are untouched.
 */
export function resolveLocalhostNames(): void {
	const lookup = dns.lookup as typeof dns.lookup & { localhostNames?: true };
	if (lookup.localhostNames) return;
	const patched = function (this: unknown, hostname: string, ...rest: unknown[]) {
		const name = typeof hostname === 'string' ? hostname.toLowerCase().replace(/\.$/, '') : '';
		const local = name.endsWith('.localhost');
		return (lookup as (...a: unknown[]) => unknown).call(
			this,
			local ? 'localhost' : hostname,
			...rest
		);
	} as unknown as typeof dns.lookup & { localhostNames?: true };
	patched.localhostNames = true;
	dns.lookup = patched;
}
