import { loadConfig, controlOrigin, startupErrors, startupWarnings } from './config.js';
import { createGateway } from './server.js';
import type { ManagedSite } from './control/managed-site.js';

const config = loadConfig();
const managedSite: ManagedSite | undefined = process.env.WHC_MANAGED_SITE === '1'
	? (await import(new URL('./private/managed/site.js', import.meta.url).href)).managedSite
	: undefined;
const devInvite = process.env.WHC_DEV_INVITE === '1';
if (devInvite && (config.scheme !== 'http' ||
	!(config.controlHost === 'localhost' || config.controlHost === '127.0.0.1' || config.controlHost.endsWith('.localhost')))) {
	throw new Error('WHC_DEV_INVITE is for a local HTTP gateway');
}
const gateway = await createGateway(config, { managedSite });
// Every interface unless WHC_LISTEN_HOST names one: `wheelhouse gateway start` keeps it to 127.0.0.1.
const port = await gateway.listen(undefined, process.env.WHC_LISTEN_HOST?.trim() || undefined);
console.log(`wheelhouse-cloud ${config.version} listening on :${port} for ${controlOrigin(config)}`);
for (const error of startupErrors(config)) console.error(error);
for (const warning of startupWarnings(config)) console.warn(warning);

// A local HTTP gateway only: with no users yet, print a first admin invite (one each start until it is used).
if (devInvite && (await gateway.store.countUsers()) === 0) {
	const { token } = await gateway.store.createInvite({ kind: 'signup', isAdmin: true, note: 'dev' });
	console.log(`dev admin invite: ${controlOrigin(config)}/invite/${token}`);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
	process.on(signal, () => {
		console.log(`${signal}: shutting down`);
		gateway.close().finally(() => process.exit(0));
	});
}
