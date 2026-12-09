import { Type } from '@nestjs/common';
import { EverConnectModule } from '../ever-connect.module';
import { UsageReportingHandler } from '../usage/usage-reporting.handler';

/**
 * The usage report is part of the module only with `EVER_CONNECT_USAGE_REPORTING_ENABLED=true`: by default its
 * handler is not registered at all, so `usage_reporting` reads "coming soon" and no employee is counted or reported.
 */
describe('Ever Platform usage reporting: registration', () => {
	const ON = { EVER_CONNECT_ENABLED: 'true', EVER_CONNECT_USAGE_REPORTING_ENABLED: 'true' };

	const providers = (env: Record<string, string | undefined>) =>
		(EverConnectModule.register(env).providers as Array<Type<unknown> | { provide: unknown }>).map((provider) =>
			typeof provider === 'function' ? provider : provider.provide
		);

	it('is not registered by default, nor without each of its conditions', () => {
		for (const env of [
			{},
			{ EVER_CONNECT_ENABLED: 'true' },
			{ ...ON, EVER_CONNECT_USAGE_REPORTING_ENABLED: 'false' },
			{ ...ON, EVER_CONNECT_USAGE_REPORTING_ENABLED: 'TRUE' },
			{ ...ON, EVER_CONNECT_ENABLED: undefined }
		]) {
			expect(providers(env)).not.toContain(UsageReportingHandler);
		}
	});

	it('is registered with the switch on', () => {
		expect(providers(ON)).toContain(UsageReportingHandler);
	});
});
