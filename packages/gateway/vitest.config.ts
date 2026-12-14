import { defineConfig } from 'vitest/config';

// The shared CI runner executes several jobs at once, so tests that pass alone can exceed
// vitest's 5-second default under load; give them headroom there and keep local defaults.
const ciTimeout = process.env.CI ? 20_000 : undefined;

export default defineConfig({
	test: {
		// Only this repo's suites: without it a local run also sweeps in nested checkouts.
		include: ['test/**/*.test.ts', 'private/fleetyard/test/**/*.test.ts'],
		// WHC_TEST_STORE picks the store the suite runs on: PGlite (unset), sqlite or postgres.
		setupFiles: ['test/store-setup.ts'],
		// Each test file boots real HTTP/WS servers, TLS certs and PGlite instances on real
		// timers; running many concurrently starves the event loop and makes timing-sensitive
		// assertions (idle sweeps, connector liveness) flaky. Local runs stay serial; the CI gate
		// (test.yml) runs four files at a time with the CI timeout above.
		fileParallelism: false,
		testTimeout: ciTimeout,
		hookTimeout: ciTimeout
	}
});
