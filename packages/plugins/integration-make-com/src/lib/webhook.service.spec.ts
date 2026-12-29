jest.mock('@gauzy/core', () => ({ RequestContext: { currentTenantId: () => 'tenant-1' } }));
jest.mock('@gauzy/config', () => ({ ConfigService: class ConfigService {} }));
jest.mock('./make-com.service', () => ({ MakeComService: class MakeComService {} }));
jest.mock('./webhook-url.validator', () => ({
	assertSafeMakeWebhookUrl: jest.fn(),
	createSsrfSafeHttpsAgent: jest.fn()
}));

import { inspect } from 'node:util';
import { throwError } from 'rxjs';
import { WebhookService } from './webhook.service';

const WEBHOOK_URL = 'https://hook.example.com/hook-secret';

describe('A Make.com webhook delivery that fails', () => {
	it('is logged with neither the hook address nor the timer data', async () => {
		const failure = Object.assign(new Error('Request failed with status code 410'), {
			config: { url: WEBHOOK_URL, data: '{"description":"private note"}' }
		});
		const http = { post: jest.fn(() => throwError(() => failure)) };
		const makeCom = {
			getIntegrationSettings: jest.fn().mockResolvedValue({ isEnabled: true, webhookUrl: WEBHOOK_URL })
		};
		const service = new WebhookService({ get: jest.fn() } as any, http as any, makeCom as any);
		const error = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);

		await service.emitTimerEvent('start', { id: 'time-log-1' } as any);

		expect(http.post).toHaveBeenCalledTimes(1);
		const logged = inspect(error.mock.calls, { depth: null });
		expect(logged).toContain('Request failed with status code 410');
		expect(logged).not.toContain('hook-secret');
		expect(logged).not.toContain('private note');
	});
});
