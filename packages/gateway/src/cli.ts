// Admin commands run inside the pod (docs/deploy.md):
//
//   node dist/cli.js invite --admin --github-login LOGIN   print a GitHub-bound invite link (72 h)
//   node dist/cli.js invite [--note TEXT]           the same, for a non-admin account
//   node dist/cli.js recovery <user name>           a recovery invite: lets that user add a passkey
//   node dist/cli.js users                          list users
import { controlOrigin, loadConfig } from './config.js';
import { openPglite, openPostgres } from './db.js';
import { Store } from './store.js';

const config = loadConfig();
const [cmd, ...args] = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const githubLogin = value('--github-login');
if (flag('--github-login') && (cmd !== 'invite' || !githubLogin || !/^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i.test(githubLogin))) {
	throw new Error('--github-login requires a GitHub login on a sign-up invite');
}

const db = config.databaseUrl ? await openPostgres(config.databaseUrl) : await openPglite(config.pgliteDir);
const store = new Store(db);
try {
	if (cmd === 'invite') {
		const note = value('--note') ?? '';
		const { invite, token } = await store.createInvite({ kind: 'signup', isAdmin: flag('--admin'), githubLogin, note });
		await store.audit('invite.created', { detail: { invite: invite.id, kind: 'signup', admin: invite.is_admin, by: 'cli' } });
		console.log(`${controlOrigin(config)}/invite/${token}`);
	} else if (cmd === 'recovery') {
		const name = args.join(' ');
		const user = (await store.listUsers()).find((u) => u.name === name);
		if (!user) throw new Error(`no user named ${JSON.stringify(name)}`);
		const { invite, token } = await store.createInvite({ kind: 'recovery', userId: user.id, note: 'cli recovery' });
		await store.audit('invite.created', { userId: user.id, detail: { invite: invite.id, kind: 'recovery', by: 'cli' } });
		console.log(`${controlOrigin(config)}/invite/${token}`);
	} else if (cmd === 'users') {
		for (const u of await store.listUsers()) {
			console.log(`${u.name}\t${u.is_admin ? 'admin' : 'user'}${u.disabled_at ? '\tdisabled' : ''}`);
		}
	} else {
		console.error('usage: cli.js invite [--admin] [--github-login LOGIN] [--note TEXT] | recovery <user name> | users');
		process.exitCode = 2;
	}
} finally {
	await db.close();
}
