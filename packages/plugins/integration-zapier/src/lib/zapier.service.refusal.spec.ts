// `@gauzy/core`'s barrel drags in the whole entity graph (pre-existing circular import). Every name it
// gives this file is replaced by a stand-in; the service only reads the current tenant from it here.
jest.mock('@gauzy/core', () => {
	function stub(this: unknown) {
		// Called as a decorator factory: hand back a no-op decorator
		return new.target ? undefined : () => undefined;
	}
	return new Proxy(
		{
			DEFAULT_ENTITY_SETTINGS: [],
			PROJECT_TIED_ENTITIES: [],
			RequestContext: { currentTenantId: () => 'tenant-1' }
		} as Record<string, unknown>,
		{
			get: (target, name: string) => (name in target ? target[name] : name === '__esModule' ? true : stub)
		}
	);
});

import { HttpException } from '@nestjs/common';
import { inspect } from 'node:util';
import { throwError } from 'rxjs';
import { ZapierService } from './zapier.service';

/**
 * A refused call to the Zapier API rejects with the HTTP client's error, whose `config` holds the request that was
 * sent, bearer token included. What the service logs and throws keeps the status and the message only.
 */
describe('ZapierService: what a refused Zapier API call leaves in the log and in the error', () => {
	const TOKEN = 'zapier-access-token-of-the-tenant';

	const build = (response?: { status: number }) => {
		const refusal = Object.assign(new Error('Request failed'), {
			config: { headers: { Authorization: `Bearer ${TOKEN}` } },
			response
		});
		const http = { get: () => throwError(() => refusal), post: () => throwError(() => refusal) };
		const service = new ZapierService(
			http as any,
			{} as any,
			{} as any,
			{} as any,
			{} as any,
			{ get: () => ({ clientId: 'id' }) } as any,
			{} as any
		);
		const log = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
		return { service, log };
	};

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['fetchZaps', (service: ZapierService) => service.fetchZaps(TOKEN)],
		['createZap', (service: ZapierService) => service.createZap({} as any, TOKEN)],
		['fetchZapTemplates', (service: ZapierService) => service.fetchZapTemplates()]
	])('%s keeps the status and leaves the token out', async (_name, call) => {
		const { service, log } = build({ status: 403 });

		const error = await call(service).catch((reason: unknown) => reason);

		expect(error).toBeInstanceOf(HttpException);
		expect((error as HttpException).getStatus()).toBe(403);
		expect((error as HttpException).getResponse()).toEqual({ message: 'Request failed', error: 'Request failed' });
		expect(log).toHaveBeenCalled();
		expect(inspect([error, log.mock.calls], { depth: null })).not.toContain(TOKEN);
	});

	it('answers 500 when Zapier did not answer at all', async () => {
		const { service } = build();

		const error = await service.fetchZaps(TOKEN).catch((reason: unknown) => reason);

		expect((error as HttpException).getStatus()).toBe(500);
	});
});
