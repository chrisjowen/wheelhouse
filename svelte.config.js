import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter({ out: 'build' }),
		// An open page asks now and then whether Wheelhouse was updated (src/lib/client/appupdate.ts).
		version: { pollInterval: 5 * 60_000 }
	}
};

export default config;
