export const WHEELHOUSE_REGISTRY = 'https://registry.npmjs.org';
export const WHEELHOUSE_PACKAGE = '@chrisjowen/wheelhouse';
export const WHEELHOUSE_PIN = {
	version: '0.31.0',
	integrity: 'sha512-En0ad/L3YbAeDoHwYR3+vD9Bmy7G1U8PZXc3gaxABEGhPLbTCso/itbtin10m0WX11OwPUeXswYGQpnNbcDDVw=='
} as const;

export interface WheelhouseSource {
	registry: string;
	package?: string;
}

export interface WheelhouseRelease extends WheelhouseSource {
	version: string;
	integrity: string;
}

export const DEFAULT_WHEELHOUSE_RELEASE: WheelhouseRelease = { registry: WHEELHOUSE_REGISTRY, ...WHEELHOUSE_PIN };

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PACKAGE_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
export const INTEGRITY_PATTERN = /^sha512-[A-Za-z0-9+/]{86}==$/;

export function checkWheelhouseSource(value: unknown): WheelhouseSource {
	if (!value || typeof value !== 'object') throw new Error('missing Wheelhouse source');
	const source = value as Partial<WheelhouseSource>;
	if (source.package !== undefined && (typeof source.package !== 'string' || !PACKAGE_PATTERN.test(source.package))) {
		throw new Error('invalid Wheelhouse npm package name');
	}
	let registry: URL | undefined;
	if (typeof source.registry === 'string' && /^https:\/\/[^\s\\?#]+$/.test(source.registry)) {
		try {
			registry = new URL(source.registry);
		} catch {
			// Report the field without echoing the supplied value.
		}
	}
	if (!registry || registry.protocol !== 'https:' || registry.username || registry.password || registry.search || registry.hash) {
		throw new Error('Wheelhouse registry must be an HTTPS npm registry URL');
	}
	return { registry: registry.href.replace(/\/$/, ''), ...(source.package ? { package: source.package } : {}) };
}

export function checkWheelhouseRelease(value: unknown): WheelhouseRelease {
	const source = checkWheelhouseSource(value);
	const { version, integrity } = value as Partial<WheelhouseRelease>;
	if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) throw new Error('invalid Wheelhouse version');
	if (typeof integrity !== 'string' || !INTEGRITY_PATTERN.test(integrity)) throw new Error('invalid Wheelhouse SHA-512 integrity');
	return { ...source, version, integrity };
}

export function wheelhouseReleaseFromEnv(env: NodeJS.ProcessEnv): WheelhouseRelease | undefined {
	const { WHC_WHEELHOUSE_REGISTRY: registry, WHC_WHEELHOUSE_PACKAGE: pkg, WHC_WHEELHOUSE_VERSION: version, WHC_WHEELHOUSE_INTEGRITY: integrity } = env;
	if ([registry, pkg, version, integrity].every((value) => value === undefined)) return undefined;
	try {
		return checkWheelhouseRelease({ registry: registry ?? WHEELHOUSE_REGISTRY, package: pkg, version, integrity });
	} catch {
		throw new Error('Set WHC_WHEELHOUSE_VERSION and WHC_WHEELHOUSE_INTEGRITY for a custom release, with a valid optional WHC_WHEELHOUSE_REGISTRY and WHC_WHEELHOUSE_PACKAGE');
	}
}
