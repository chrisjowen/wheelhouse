// The store every test opens where it would open PGlite (openPglite, and a gateway with no database
// configured): WHC_TEST_STORE=sqlite runs the suite on node:sqlite, WHC_TEST_STORE=postgres on the
// Postgres at WHC_TEST_DATABASE_URL, each open in a database of its own. Unset, PGlite as before.
import crypto from 'node:crypto';
import { vi } from 'vitest';

const store = process.env.WHC_TEST_STORE;
if (store && store !== 'pglite') {
	if (store !== 'sqlite' && store !== 'postgres') throw new Error(`WHC_TEST_STORE must be sqlite, postgres or pglite, not ${store}`);
	const admin = process.env.WHC_TEST_DATABASE_URL;
	if (store === 'postgres' && !admin) throw new Error('WHC_TEST_STORE=postgres needs WHC_TEST_DATABASE_URL');
	vi.doMock('../src/db.js', async (importOriginal) => {
		const db = await importOriginal<typeof import('../src/db.js')>();
		/** A database of its own on the test Postgres, as the URL returned. */
		const freshDatabase = async (): Promise<string> => {
			const pg = (await import('pg')).default;
			const name = `t_${crypto.randomBytes(8).toString('hex')}`;
			const client = new pg.Client({ connectionString: admin });
			await client.connect();
			try {
				await client.query(`create database ${name}`);
			} finally {
				await client.end();
			}
			const url = new URL(admin!);
			url.pathname = `/${name}`;
			return url.href;
		};
		const open = async (dataDir?: string) =>
			store === 'sqlite'
				? db.openSqliteStore(dataDir && !dataDir.includes('://') ? `${dataDir.replace(/\/+$/, '')}/gateway.sqlite` : undefined)
				: db.openPostgres(await freshDatabase());
		return {
			...db,
			openPglite: open,
			openStore: (config: { databaseUrl?: string; pgliteDir?: string; sqliteFile?: string }) =>
				config.databaseUrl || config.sqliteFile ? db.openStore(config) : open(config.pgliteDir)
		};
	});
}
