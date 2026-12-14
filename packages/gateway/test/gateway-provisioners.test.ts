import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { buildRuntimeConfig } from '../src/gateway/cli.js';
import { createGatewayRuntime } from '../src/gateway/runtime.js';
import { GCloudProvisioner } from '../src/gateway/provisioners/gcloud.js';
import { KubernetesProvisioner, type KubernetesApi, type KubernetesApiResponse } from '../src/gateway/provisioners/kubernetes.js';

const runtimes: Awaited<ReturnType<typeof createGatewayRuntime>>[] = [];

afterEach(async () => {
	await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});

describe('GCloud Compute Engine provisioner', () => {
	it('creates, starts, stops, reads and deletes a VM through the versioned target contract', async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = [];
		const fakeFetch: typeof fetch = async (input, init) => {
			const url = String(input);
			calls.push({ url, init });
			if (init?.method === 'GET') return new Response(JSON.stringify({ status: 'RUNNING', labels: { 'wh-managed': 'true' } }), { status: 200 });
			if (init?.method === 'DELETE') return new Response(null, { status: 204 });
			return new Response(JSON.stringify({ name: 'operation-123' }), { status: 200 });
		};
		const provisioner = new GCloudProvisioner(
			{ project: 'worker-project', zone: 'us-central1-a', machineType: 'e2-standard-2', image: 'projects/worker-project/global/images/worker' },
			{ fetch: fakeFetch, tokens: { getAccessToken: async () => 'fake-access-token' } }
		);

		const target = await provisioner.create({ targetId: 'worker-01', name: 'Build worker', bootstrapData: '{"enrollment":"one-time-value"}' }, 'request-123');
		expect(target).toBe('worker-01');
		const createBody = JSON.parse(String(calls[0]!.init?.body));
		expect(createBody).toMatchObject({
			name: 'worker-01',
			machineType: 'zones/us-central1-a/machineTypes/e2-standard-2',
			labels: { 'wh-managed': 'true', 'wh-target-id': 'worker-01' }
		});
		expect(createBody.requestId).toMatch(/^[0-9a-f-]{36}$/);
		const startup = createBody.metadata.items.find((item: { key: string }) => item.key === 'startup-script').value as string;
		expect(startup).toContain('/var/lib/whc-hosted/provision.json');
		expect(startup).not.toContain('one-time-value');
		expect(calls[0]!.init?.headers).toMatchObject({ authorization: 'Bearer fake-access-token' });

		await provisioner.start(target);
		await provisioner.stop(target);
		expect(await provisioner.state(target)).toBe('RUNNING');
		await provisioner.destroy(target);
		expect(calls.map((call) => `${call.init?.method} ${new URL(call.url).pathname}`)).toEqual([
			'POST /compute/v1/projects/worker-project/zones/us-central1-a/instances',
			'GET /compute/v1/projects/worker-project/zones/us-central1-a/instances/worker-01',
			'POST /compute/v1/projects/worker-project/zones/us-central1-a/instances/worker-01/start',
			'GET /compute/v1/projects/worker-project/zones/us-central1-a/instances/worker-01',
			'POST /compute/v1/projects/worker-project/zones/us-central1-a/instances/worker-01/stop',
			'GET /compute/v1/projects/worker-project/zones/us-central1-a/instances/worker-01',
			'GET /compute/v1/projects/worker-project/zones/us-central1-a/instances/worker-01',
			'DELETE /compute/v1/projects/worker-project/zones/us-central1-a/instances/worker-01'
		]);
	});

	it('refuses to operate on instances without the Gateway ownership label', async () => {
		const methods: string[] = [];
		const provisioner = new GCloudProvisioner(
			{ project: 'p', zone: 'z', machineType: 'e2-small', image: 'image' },
			{
				fetch: async (_input, init) => {
					methods.push(init?.method ?? 'GET');
					return new Response(JSON.stringify({ status: 'RUNNING', labels: {} }), { status: 200 });
				},
				tokens: { getAccessToken: async () => 'test' }
			}
		);
		await expect(provisioner.destroy('worker-01')).rejects.toThrow('not managed by this Gateway');
		expect(methods).toEqual(['GET']);
	});

	it('treats a provider 404 as an absent target without exposing response bodies', async () => {
		const provisioner = new GCloudProvisioner(
			{ project: 'p', zone: 'z', machineType: 'e2-small', image: 'image' },
			{
				fetch: async () => new Response(JSON.stringify({ error: 'private provider detail' }), { status: 404 }),
				tokens: { getAccessToken: async () => 'test' }
			}
		);
		expect(await provisioner.state('worker-01')).toBeUndefined();
		await expect(provisioner.start('worker-01')).rejects.toThrow('does not exist');
	});
});

class FakeKubernetesApi implements KubernetesApi {
	calls: Array<{ path: string; method: string; body?: unknown }> = [];
	secret?: Record<string, unknown>;
	statefulSet?: Record<string, any>;
	claimDeleted = false;

	async request(path: string, method: string, body?: unknown): Promise<KubernetesApiResponse> {
		this.calls.push({ path, method, body });
		if (method === 'POST' && path.endsWith('/secrets')) {
			if (this.secret) return { status: 409, body: {} };
			this.secret = body as Record<string, unknown>;
			return { status: 201, body: {} };
		}
		if (method === 'POST' && path.endsWith('/statefulsets')) {
			if (this.statefulSet) return { status: 409, body: {} };
			this.statefulSet = { ...(body as Record<string, any>), status: { replicas: 1, readyReplicas: 0 } };
			return { status: 201, body: {} };
		}
		if (path.includes('/persistentvolumeclaims?')) return { status: 200, body: { items: [{ metadata: { name: 'home-worker-0', labels: { 'app.kubernetes.io/managed-by': 'wheelhouse-gateway', 'app.kubernetes.io/instance': 'wh-worker', 'wheelhouse.dev/target-id': 'worker' } } }] } };
		if (path.endsWith('/scale') && method === 'GET') return { status: this.statefulSet ? 200 : 404, body: { metadata: { resourceVersion: '9' }, spec: { replicas: this.statefulSet?.spec.replicas } } };
		if (path.endsWith('/scale') && method === 'PUT') {
			if (!this.statefulSet) return { status: 404, body: {} };
			this.statefulSet.spec.replicas = (body as { spec: { replicas: number } }).spec.replicas;
			return { status: 200, body: {} };
		}
		if (path.includes('/statefulsets/')) {
			if (method === 'GET') return this.statefulSet ? { status: 200, body: this.statefulSet } : { status: 404, body: {} };
			if (method === 'DELETE') {
				this.statefulSet = undefined;
				return { status: 200, body: {} };
			}
		}
		if (path.includes('/secrets/')) {
			if (method === 'GET') return this.secret ? { status: 200, body: this.secret } : { status: 404, body: {} };
			if (method === 'DELETE') {
				this.secret = undefined;
				return { status: 200, body: {} };
			}
		}
		if (path.includes('/persistentvolumeclaims/')) {
			if (method === 'DELETE') {
				this.claimDeleted = true;
				return { status: 200, body: {} };
			}
		}
		return { status: 404, body: {} };
	}
}

describe('Kubernetes StatefulSet provisioner', () => {
	it('uses a Secret-backed first boot and persistent home, then scales and destroys lifecycle resources', async () => {
		const api = new FakeKubernetesApi();
		const provisioner = new KubernetesProvisioner(
			{ apiServer: 'https://k8s.example.net:6443', namespace: 'wheelhouse-workers', image: 'registry.example.net/worker:stable', storageClass: 'fast', storageSize: '30Gi' },
			{ api }
		);
		const target = await provisioner.create({ targetId: 'worker', name: 'Build worker', bootstrapData: '{"token":"one-time"}' });
		expect(target).toBe('wh-worker');
		const data = api.secret!.data as Record<string, string>;
		expect(Buffer.from(data['provision.json']!, 'base64').toString()).toContain('one-time');
		const workload = api.statefulSet!;
		expect(workload.kind).toBe('StatefulSet');
		expect(workload.spec.volumeClaimTemplates[0].spec.resources.requests.storage).toBe('30Gi');
		expect(workload.spec.template.spec.automountServiceAccountToken).toBe(false);
		expect(workload.spec.template.spec.containers[0].env).toContainEqual({ name: 'WHC_BOOTSTRAP_PATH', value: '/run/wheelhouse/bootstrap/provision.json' });
		expect(workload.spec.template.spec.volumes[0].secret.secretName).toBe('wh-worker-bootstrap');
		expect(await provisioner.state(target)).toBe('starting');

		api.statefulSet!.status.readyReplicas = 1;
		expect(await provisioner.state(target)).toBe('running');
		await provisioner.stop(target);
		expect(await provisioner.state(target)).toBe('stopping');
		api.statefulSet!.status.replicas = 0;
		expect(await provisioner.state(target)).toBe('stopped');
		await provisioner.start(target);
		expect(api.statefulSet!.spec.replicas).toBe(1);
		await provisioner.destroy(target);
		expect(api.statefulSet).toBeUndefined();
		expect(api.secret).toBeUndefined();
		expect(api.claimDeleted).toBe(true);
	});

	it('cleans up its new bootstrap Secret if a colliding StatefulSet is not owned', async () => {
		const api = new FakeKubernetesApi();
		api.statefulSet = { metadata: { labels: { 'app.kubernetes.io/managed-by': 'another-tool', 'wheelhouse.dev/target-id': 'other' } } };
		const provisioner = new KubernetesProvisioner({ apiServer: 'https://k8s.example.net', namespace: 'default', image: 'worker' }, { api });
		await expect(provisioner.create({ targetId: 'worker', name: 'Worker', bootstrapData: '{"token":"one-time"}' })).rejects.toThrow('not managed by this Gateway');
		expect(api.secret).toBeUndefined();
		expect(api.calls.some((call) => call.method === 'DELETE' && call.path.includes('/secrets/'))).toBe(true);
	});

	it('refuses to destroy resources without Gateway ownership labels', async () => {
		const api = new FakeKubernetesApi();
		api.statefulSet = { metadata: { labels: { 'app.kubernetes.io/managed-by': 'another-tool', 'wheelhouse.dev/target-id': 'worker' } } };
		const provisioner = new KubernetesProvisioner({ apiServer: 'https://k8s.example.net', namespace: 'default', image: 'worker' }, { api });
		await expect(provisioner.destroy('wh-worker')).rejects.toThrow('not managed by this Gateway');
		expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);
	});

	it('refuses cleartext remote Kubernetes APIs and unsafe references', () => {
		const api = new FakeKubernetesApi();
		expect(() => new KubernetesProvisioner({ apiServer: 'http://k8s.example.net', namespace: 'default', image: 'worker' }, { api })).toThrow('must use HTTPS');
		const provisioner = new KubernetesProvisioner({ apiServer: 'https://k8s.example.net', namespace: 'default', image: 'worker' }, { api });
		return expect(provisioner.state('../other')).rejects.toThrow('invalid Kubernetes target reference');
	});
});

function request(origin: string, host: string, path: string, method: string, body?: string, headers: Record<string, string> = {}) {
	const url = new URL(origin);
	return new Promise<{ status: number; json: any }>((resolve, reject) => {
		const req = http.request(
			{ hostname: url.hostname, port: url.port, path, method, headers: { host, ...(body ? { 'content-type': 'application/json' } : {}), ...headers } },
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => resolve({ status: res.statusCode ?? 0, json: chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} }));
			}
		);
		req.on('error', reject);
		if (body) req.write(body);
		req.end();
	});
}

describe('Crew Dispatcher API', () => {
	it('authenticates, leases capacity idempotently, renews and releases', async () => {
		let now = 1_000_000;
		const apiToken = 'test-crew-dispatcher-token-long-enough';
		const gateway = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: 'http://cloud.localhost' }), {
			enabledModules: ['remote-access', 'crew-dispatcher'],
			crewDispatcher: {
				apiToken,
				now: () => now,
				leaseDurationMs: 60_000,
				targets: [{ id: 'worker-east', transport: 'gateway', endpoint: 'wss://worker-east.example.net/connect', capacity: 1 }]
			}
		});
		runtimes.push(gateway);
		const port = await gateway.listen(0, '127.0.0.1');
		const origin = `http://127.0.0.1:${port}`;
		const body = JSON.stringify({ workerId: 'worker-123' });
		const unauthorized = await request(origin, 'cloud.localhost', '/v1/crew/leases', 'POST', body, { 'idempotency-key': 'task-123' });
		expect(unauthorized.status).toBe(401);
		expect(JSON.stringify(unauthorized.json)).not.toContain(apiToken);

		const headers = { authorization: `Bearer ${apiToken}`, 'idempotency-key': 'task-123' };
		const first = await request(origin, 'cloud.localhost', '/v1/crew/leases', 'POST', body, headers);
		expect(first.status).toBe(201);
		expect(first.json.connection).toEqual({ transport: 'gateway', endpoint: 'wss://worker-east.example.net/connect', targetId: 'worker-east' });
		const retry = await request(origin, 'cloud.localhost', '/v1/crew/leases', 'POST', body, headers);
		expect(retry.status).toBe(200);
		expect(retry.json.leaseId).toBe(first.json.leaseId);

		const conflict = await request(origin, 'cloud.localhost', '/v1/crew/leases', 'POST', JSON.stringify({ workerId: 'other-worker' }), headers);
		expect(conflict.status).toBe(409);
		const full = await request(origin, 'cloud.localhost', '/v1/crew/leases', 'POST', JSON.stringify({ workerId: 'second-worker' }), { authorization: `Bearer ${apiToken}`, 'idempotency-key': 'task-456' });
		expect(full.status).toBe(409);

		now += 30_000;
		const renewed = await request(origin, 'cloud.localhost', `/v1/crew/leases/${first.json.leaseId}/renew`, 'POST', undefined, { authorization: `Bearer ${apiToken}` });
		expect(renewed.status).toBe(200);
		expect(renewed.json.expiresAt).toBe(now + 60_000);
		const released = await request(origin, 'cloud.localhost', `/v1/crew/leases/${first.json.leaseId}`, 'DELETE', undefined, { authorization: `Bearer ${apiToken}` });
		expect(released.status).toBe(200);
		const next = await request(origin, 'cloud.localhost', '/v1/crew/leases', 'POST', JSON.stringify({ workerId: 'second-worker' }), { authorization: `Bearer ${apiToken}`, 'idempotency-key': 'task-456' });
		expect(next.status).toBe(201);
	}, 30_000);
});

describe('gateway target config', () => {
	const base = { version: 1 as const, publicUrl: 'https://gateway.example.net' };

	it('accepts GCloud and Kubernetes provider configuration without credentials', () => {
		expect(buildRuntimeConfig({
			...base,
			targetProvisioner: { kind: 'gcloud', project: 'p', zone: 'us-central1-a', machineType: 'e2-standard-2', image: 'projects/p/global/images/worker' }
		}, '/tmp').targetProvisioner?.kind).toBe('gcloud');
		expect(buildRuntimeConfig({
			...base,
			targetProvisioner: { kind: 'kubernetes', apiServer: 'https://k8s.example.net', namespace: 'workers', image: 'registry.example.net/worker', tokenEnv: 'KUBE_TOKEN' }
		}, '/tmp').targetProvisioner?.kind).toBe('kubernetes');
	});

	it('requires a dispatcher module config and an environment reference instead of a token value', () => {
		expect(() => buildRuntimeConfig({ ...base, modules: ['crew-dispatcher'] }, '/tmp')).toThrow('crewDispatcher config is missing');
		const result = buildRuntimeConfig({
			...base,
			modules: ['crew-dispatcher'],
			crewDispatcher: { tokenEnv: 'CREW_TOKEN', targets: [{ id: 'worker', transport: 'ssh', endpoint: 'ssh://worker.internal:22', capacity: 2 }] }
		}, '/tmp');
		expect(result.crewDispatcher?.tokenEnv).toBe('CREW_TOKEN');
	});
});
