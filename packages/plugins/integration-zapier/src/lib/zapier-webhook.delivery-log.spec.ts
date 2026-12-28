// The barrel of `@gauzy/core` drags in the whole entity graph: every name it gives these files is a stand-in.
jest.mock('@gauzy/core', () => {
	function stub(this: unknown) {
		return new.target ? undefined : () => undefined;
	}
	return new Proxy({ DEFAULT_ENTITY_SETTINGS: [], PROJECT_TIED_ENTITIES: [] } as Record<string, unknown>, {
		get: (target, name: string) => (name in target ? target[name] : name === '__esModule' ? true : stub)
	});
});

import { inspect } from 'node:util';
import { throwError } from 'rxjs';
import { ZapierWebhookService } from './zapier-webhook.service';

const TARGET_URL = 'https://hooks.example.com/catch/hook-secret';

describe('A Zapier webhook delivery that fails', () => {
	it('is logged by its subscription, with neither the hook address nor the timer data', async () => {
		const subscription = {
			id: 'subscription-1',
			targetUrl: TARGET_URL,
			event: 'timer.status.changed',
			tenantId: 'tenant-1',
			organizationId: 'organization-1'
		};
		const failure = Object.assign(new Error('Request failed with status code 410'), {
			config: { url: TARGET_URL, data: '{"description":"private note"}' }
		});
		const repository = { find: jest.fn().mockResolvedValue([subscription]) };
		const http = { post: jest.fn(() => throwError(() => failure)) };
		const service = new ZapierWebhookService(repository as any, http as any);
		const error = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

		await service.notifyTimerStatusChanged({
			event: 'timer.status.changed',
			action: 'start',
			tenantId: 'tenant-1',
			organizationId: 'organization-1',
			data: { id: 'time-log-1' } as any
		});

		expect(http.post).toHaveBeenCalledTimes(1);
		const logged = inspect(error.mock.calls, { depth: null });
		expect(logged).toContain('subscription-1');
		expect(logged).toContain('Request failed with status code 410');
		expect(logged).not.toContain('hook-secret');
		expect(logged).not.toContain('private note');
	});
});
