import { GATEWAY_SPI_VERSION, type GatewayHttpAdapter } from './spi.js';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const GATEWAY_MODULE_IDS = [
	'remote-access',
	'second-mate-ssh-tunnel',
	'scheduler-event-bridge',
	'crew-dispatcher'
] as const;

export type GatewayModuleId = (typeof GATEWAY_MODULE_IDS)[number];
export type GatewayModuleState = 'ready' | 'stub';

export interface GatewayModule extends GatewayHttpAdapter {
	readonly id: GatewayModuleId;
	readonly spiVersion: typeof GATEWAY_SPI_VERSION;
	readonly state: GatewayModuleState;
	readonly description: string;
	start?(): Promise<void>;
	close?(): Promise<void>;
}

export interface GatewayModuleInfo {
	id: GatewayModuleId;
	enabled: boolean;
	state: GatewayModuleState;
	description: string;
}

const builtins: GatewayModule[] = [
	{
		id: 'remote-access',
		spiVersion: GATEWAY_SPI_VERSION,
		state: 'ready',
		description: 'HTTP, WebSocket and bounded stream relay.'
	},
	{
		id: 'second-mate-ssh-tunnel',
		spiVersion: GATEWAY_SPI_VERSION,
		state: 'stub',
		description: 'Requires the Fleetyard hosted-machine product adapter to serve SSH routes.'
	},
	{
		id: 'scheduler-event-bridge',
		spiVersion: GATEWAY_SPI_VERSION,
		state: 'stub',
		description: 'Reserved module; no Gateway scheduler or event source is installed yet.'
	},
	{
		id: 'crew-dispatcher',
		spiVersion: GATEWAY_SPI_VERSION,
		state: 'stub',
		description: 'Reserved module; individual worker placement is not implemented.'
	}
];

export class GatewayModuleRegistry {
	private modules = new Map<GatewayModuleId, GatewayModule>();
	private enabled = new Set<GatewayModuleId>();
	private started: GatewayModule[] = [];

	constructor(overrides: readonly GatewayModule[] = []) {
		for (const module of builtins) this.register(module);
		const seen = new Set<GatewayModuleId>();
		for (const module of overrides) {
			if (seen.has(module.id)) throw new Error(`Gateway module ${module.id} is configured more than once`);
			seen.add(module.id);
			if (module.spiVersion !== GATEWAY_SPI_VERSION) {
				throw new Error(`Gateway module ${module.id} uses unsupported SPI version ${module.spiVersion}`);
			}
			this.modules.set(module.id, module);
		}
	}

	register(module: GatewayModule): void {
		if (module.spiVersion !== GATEWAY_SPI_VERSION) {
			throw new Error(`Gateway module ${module.id} uses unsupported SPI version ${module.spiVersion}`);
		}
		if (this.modules.has(module.id)) throw new Error(`Gateway module ${module.id} is already registered`);
		this.modules.set(module.id, module);
	}

	configure(enabled: readonly string[]): void {
		const selected = new Set<GatewayModuleId>();
		for (const id of enabled) {
			if (!GATEWAY_MODULE_IDS.includes(id as GatewayModuleId)) throw new Error(`Unknown Gateway module: ${id}`);
			const typedId = id as GatewayModuleId;
			if (!this.modules.has(typedId)) throw new Error(`Gateway module ${id} has no registered implementation`);
			selected.add(typedId);
		}
		this.enabled = selected;
	}

	async start(): Promise<void> {
		try {
			for (const id of this.enabled) {
				const module = this.modules.get(id)!;
				if (module.state === 'stub') continue;
				await module.start?.();
				this.started.push(module);
			}
		} catch (error) {
			await this.close();
			throw error;
		}
	}

	async close(): Promise<void> {
		for (const module of this.started.splice(0).reverse()) await module.close?.();
	}

	async handleRequest(req: IncomingMessage, res: ServerResponse, ip: string, path: string): Promise<boolean> {
		for (const id of this.enabled) {
			const module = this.modules.get(id);
			if (module?.handleRequest && (await module.handleRequest(req, res, ip, path))) return true;
		}
		return false;
	}

	isEnabled(id: GatewayModuleId): boolean {
		return this.enabled.has(id);
	}

	list(): GatewayModuleInfo[] {
		return GATEWAY_MODULE_IDS.flatMap((id) => {
			const module = this.modules.get(id);
			return module ? [{ id, enabled: this.enabled.has(id), state: module.state, description: module.description }] : [];
		});
	}
}
