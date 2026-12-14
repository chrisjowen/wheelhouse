import type { IncomingMessage, ServerResponse } from 'node:http';

/** Major version of the adapter contracts exported by wheelhouse-gateway. */
export const GATEWAY_SPI_VERSION = 1 as const;

export interface StoragePort {
	query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
	exec(sql: string): Promise<void>;
	close(): Promise<void>;
}

export interface Principal {
	subject: string;
	claims?: Readonly<Record<string, string | number | boolean>>;
}

export interface AuthChallenge {
	id: string;
	kind: string;
	data?: Readonly<Record<string, unknown>>;
}

/** Authentication establishes identity only; it does not grant permission to perform an action. */
export interface AuthProvider {
	readonly spiVersion: typeof GATEWAY_SPI_VERSION;
	authenticate(request: Request): Promise<Principal | undefined>;
	begin?(request: Request): Promise<AuthChallenge>;
	complete?(request: Request, challenge: AuthChallenge): Promise<Principal>;
	revoke?(principal: Principal): Promise<void>;
}

export type GatewayAction = string;
export interface GatewayResource {
	type: string;
	id?: string;
}
export type AuthorizationDecision = { allowed: true } | { allowed: false; reason?: string };

/** Product policy is evaluated separately from identity and provider credentials. */
export interface AuthorizationPolicy {
	readonly spiVersion: typeof GATEWAY_SPI_VERSION;
	authorize(principal: Principal, action: GatewayAction, resource: GatewayResource): Promise<AuthorizationDecision>;
}

/** Provider-specific target input is a type parameter, not a Fleetyard type in the SPI. */
export interface TargetProvisioner<TargetSpec, TargetRef = string, ProviderState = unknown> {
	/** Legacy Fleetyard provisioners omit this during the compatibility transition. */
	readonly spiVersion?: typeof GATEWAY_SPI_VERSION;
	create(spec: TargetSpec, idempotencyKey?: string): Promise<TargetRef>;
	start(target: TargetRef): Promise<void>;
	stop(target: TargetRef): Promise<void>;
	destroy(target: TargetRef): Promise<void>;
	state(target: TargetRef): Promise<ProviderState | undefined>;
	close?(): Promise<void>;
}

export interface Scheduler<Event> {
	readonly spiVersion: typeof GATEWAY_SPI_VERSION;
	schedule(at: number, event: Event, idempotencyKey: string): Promise<void>;
	cancel(idempotencyKey: string): Promise<void>;
}

export interface EventSource<Cursor, Event> {
	readonly spiVersion: typeof GATEWAY_SPI_VERSION;
	subscribe(
		after: Cursor | undefined,
		deliver: (event: Event, cursor: Cursor) => Promise<void>
	): Promise<() => void>;
}

export interface RemoteAccessConnection<Request, Response> {
	request(request: Request): Promise<Response>;
	close(): Promise<void>;
}

export interface RemoteAccessTransport<Session, Request, Response> {
	readonly spiVersion: typeof GATEWAY_SPI_VERSION;
	open(session: Session): Promise<RemoteAccessConnection<Request, Response>>;
}

/** Optional HTTP hooks let a product layer add routes without owning Gateway transport. */
export interface GatewayHttpAdapter {
	handleRequest?(request: IncomingMessage, response: ServerResponse, ip: string, path: string): Promise<boolean>;
}
