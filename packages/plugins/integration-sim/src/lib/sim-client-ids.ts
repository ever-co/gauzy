/// <reference path="./typings.d.ts" />
import { BadRequestException } from '@nestjs/common';
import type { GetWorkflowRunOptions, SimStudioClient } from 'simstudio-ts-sdk';

export type SimStudioClientClass = new (config: { apiKey: string; baseUrl?: string }) => SimStudioClient;

/** An id as one segment of a URL path. */
function toPathSegment(id: string): string {
	if (id === '.' || id === '..') {
		throw new BadRequestException('Invalid SIM workflow or job ID');
	}
	return encodeURIComponent(id);
}

/**
 * The SDK's client, with every workflow, run and job id encoded before the SDK puts it in a URL.
 *
 * The SDK writes ids into the path as they are, and they come from the caller: an id holding `/`, `?` or `..` would
 * reach any other endpoint of the SIM API with the connection's key, which can be the installation's own.
 *
 * `validateWorkflow`, `executeWorkflowSync` and `executeWithRetry` go through the methods below.
 */
export function withEncodedIds(Client: SimStudioClientClass): SimStudioClientClass {
	return class extends Client {
		override async executeWorkflow(workflowId: string, ...args: any[]) {
			return super.executeWorkflow(toPathSegment(workflowId), ...args);
		}

		override async getWorkflowStatus(workflowId: string) {
			return super.getWorkflowStatus(toPathSegment(workflowId));
		}

		override async getJobStatus(taskId: string) {
			return super.getJobStatus(toPathSegment(taskId));
		}

		override async getWorkflowRun(workflowId: string, runId: string, options?: GetWorkflowRunOptions) {
			return super.getWorkflowRun(toPathSegment(workflowId), toPathSegment(runId), options);
		}
	};
}
