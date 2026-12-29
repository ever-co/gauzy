import { BadRequestException } from '@nestjs/common';
import { SimStudioClientClass, withEncodedIds } from './sim-client-ids';

/** The URLs a client asked for, as `fetch` would resolve them. */
const requested: string[] = [];

/** Builds its URLs as simstudio-ts-sdk 0.2 does: the ids are written into the path as they are. */
class SdkClient {
	constructor(private readonly config: { apiKey: string; baseUrl?: string }) {}

	async executeWorkflow(workflowId: string, input?: unknown) {
		this.request(`/api/v2/workflows/${workflowId}/execute`);
		return { success: true, output: input };
	}

	async executeWithRetry(workflowId: string, input?: unknown) {
		return this.executeWorkflow(workflowId, input);
	}

	async getWorkflowStatus(workflowId: string) {
		this.request(`/api/workflows/${workflowId}/status`);
		return { isDeployed: true, needsRedeployment: false };
	}

	async validateWorkflow(workflowId: string) {
		const status = await this.getWorkflowStatus(workflowId);
		return status.isDeployed;
	}

	async getJobStatus(taskId: string) {
		this.request(`/api/jobs/${taskId}`);
		return { taskId };
	}

	async getWorkflowRun(workflowId: string, runId: string) {
		this.request(`/api/v2/workflows/${workflowId}/runs/${runId}`);
		return { workflowId, runId };
	}

	private request(path: string): void {
		const url = new URL(`${this.config.baseUrl}${path}`);
		requested.push(`${url.pathname}${url.search}`);
	}
}

/**
 * The ids of the SIM routes come from the caller (`GET /integration/sim/jobs/:taskId/status`), and the answer of the
 * SIM API is given back.
 */
describe('withEncodedIds', () => {
	const Client = withEncodedIds(SdkClient as unknown as SimStudioClientClass);
	const client = new Client({ apiKey: 'sim_test', baseUrl: 'https://sim.example.com' });

	beforeEach(() => {
		requested.length = 0;
	});

	it('sends a plain id as it is', async () => {
		const workflowId = '3f0c2a53-1c1b-4c55-9f0e-1d2e3f4a5b6c';

		await client.executeWithRetry(workflowId, { hours: 2 });
		await client.validateWorkflow(workflowId);
		await client.getJobStatus('run_a1B2-c3');
		await client.getWorkflowRun(workflowId, 'run-1', { includeOutput: true });

		expect(requested).toEqual([
			`/api/v2/workflows/${workflowId}/execute`,
			`/api/workflows/${workflowId}/status`,
			'/api/jobs/run_a1B2-c3',
			`/api/v2/workflows/${workflowId}/runs/run-1`
		]);
	});

	it('keeps an id inside its own path segment', async () => {
		const id = '../../other?x=1#';
		const segment = encodeURIComponent(id);

		await client.executeWithRetry(id);
		await client.validateWorkflow(id);
		await client.getJobStatus(id);
		await client.getWorkflowRun(id, id);

		expect(requested).toEqual([
			`/api/v2/workflows/${segment}/execute`,
			`/api/workflows/${segment}/status`,
			`/api/jobs/${segment}`,
			`/api/v2/workflows/${segment}/runs/${segment}`
		]);
	});

	it.each(['.', '..'])('refuses the dot segment %s', async (id) => {
		await expect(client.getJobStatus(id)).rejects.toBeInstanceOf(BadRequestException);
		expect(requested).toEqual([]);
	});
});
