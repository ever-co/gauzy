import 'reflect-metadata';
import { of, throwError } from 'rxjs';
import { GauzyAIService } from './gauzy-ai.service';
import { IntegrationAIModule } from './integration-ai.module';
import { AnalysisController } from './analysis/analysis.controller';
import { AnalysisBroker } from './analysis/analysis-broker';

// Inspect the real module wiring without a database, employee records or an external provider.
jest.mock('@gauzy/core', () => ({}));
jest.mock('./gauzy-ai.module', () => ({ GauzyAIModule: { forRoot: () => class {} } }));
jest.mock('./integration-ai.controller', () => ({ IntegrationAIController: class {} }));
jest.mock('./integration-ai.service', () => ({ IntegrationAIService: class {} }));
jest.mock('./analysis/analysis-access.service', () => ({ AnalysisAccess: class {} }));
jest.mock('./analysis/analysis.controller', () => ({
	AnalysisController: class {},
	AnalysisCallbackController: class {}
}));
jest.mock('@apollo/client/core', () => ({}));

function providerNames(provider: unknown): string[] {
	const entry = provider as { provide?: unknown; useClass?: unknown; useExisting?: unknown };
	return [provider, entry?.provide, entry?.useClass, entry?.useExisting].flatMap((token) => {
		if (typeof token === 'string') return [token];
		if (typeof token === 'function') return [token.name];
		if (typeof token === 'symbol' && token.description) return [token.description];
		return [];
	});
}

it('detects class, token, implementation and alias registrations', () => {
	for (const entry of [
		AnalysisBroker,
		{ provide: AnalysisBroker },
		{ provide: 'wrapper', useClass: AnalysisBroker },
		{ provide: 'wrapper', useExisting: AnalysisBroker }
	]) {
		expect(providerNames(entry)).toContain(AnalysisBroker.name);
	}
	expect(providerNames({ provide: 'IntegrationAIEventSubscriber' })).toContain('IntegrationAIEventSubscriber');
	expect(providerNames({ useExisting: Symbol('IntegrationAIAnalysisService') })).toContain('IntegrationAIAnalysisService');
});

it('keeps protected reviews registered without a screenshot event subscriber or key middleware', () => {
	const providers = Reflect.getMetadata('providers', IntegrationAIModule);
	expect(providers).toContainEqual(expect.objectContaining({ provide: AnalysisBroker }));
	expect(Reflect.getMetadata('controllers', IntegrationAIModule)).toContain(AnalysisController);
	const names = providers.flatMap(providerNames);
	expect(names).toContain(AnalysisBroker.name);
	expect(names).not.toContain('IntegrationAIEventSubscriber');
	expect(names).not.toContain('IntegrationAIAnalysisService');
	const forRoutes = jest.fn();
	new IntegrationAIModule().configure({ apply: () => ({ forRoutes }) } as never);
	const paths = forRoutes.mock.calls[0].map((route: { path: string }) => route.path);
	expect(paths).toContain('/employee-job');
	expect(paths).not.toContain('/timesheet/screenshot');
	expect(paths).not.toContain('/job-preset');
	expect(paths).not.toContain('/employee-job/:id/job-search-status');
	expect(paths.some((path: string) => path.startsWith('/job-preset/employee'))).toBe(false);
});

it('skips legacy profile and activation calls without inspecting employees or credentials', async () => {
	const read = jest.fn(() => {
		throw new Error('Legacy profile read');
	});
	const service = Object.assign(Object.create(GauzyAIService.prototype), {
		_client: {}, query: read, mutate: read, syncUser: read, syncEmployee: read
	});
	await expect(service.syncEmployees(new Proxy([], { get: read }))).resolves.toBe(false);
	await expect(service.updateEmployeeStatus(new Proxy({}, { get: read }))).resolves.toBe(false);
	expect(read).not.toHaveBeenCalled();
});

it('refuses a legacy image before reading or sending the file', async () => {
	const sendRequest = jest.fn(() => of({ data: [] }));
	const filename = jest.fn(() => 'synthetic.png');
	const service = Object.assign(Object.create(GauzyAIService.prototype), { sendRequest });
	await expect(
		service.analyzeImage(Buffer.from('synthetic'), {
			get filename() {
				return filename();
			}
		})
	).rejects.toMatchObject({
		status: 403
	});
	expect(filename).not.toHaveBeenCalled();
	expect(sendRequest).not.toHaveBeenCalled();
});

it('ignores the legacy logging flag even on a successful employee application response', async () => {
	const body = { proposal: 'private-response' };
	const request = jest.fn(() => of({ data: body }));
	const service = Object.assign(Object.create(GauzyAIService.prototype), {
		logging: true,
		_configService: { get: () => 'private-config' },
		_requestConfigProvider: { getConfig: () => ({ apiSecret: 'private-key' }) },
		_http: { request }
	});
	const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
	try {
		await expect(service.getEmployeeJobApplication('synthetic')).resolves.toEqual(body);
		expect(request).toHaveBeenCalledWith(
			expect.objectContaining({ headers: expect.objectContaining({ 'X-API-KEY': 'private-key' }) })
		);
		expect(log).not.toHaveBeenCalled();
	} finally {
		log.mockRestore();
	}
});

it.each(['sync', 'async'])('keeps only the HTTP failure status on a %s transport error', async (mode) => {
	const error = {
		message: 'private-error',
		config: { headers: { authorization: 'private-token' } },
		response: { data: 'private-employee', status: 429 }
	};
	const service = Object.assign(Object.create(GauzyAIService.prototype), {
		_configService: { get: () => 'private-config' },
		_requestConfigProvider: { getConfig: () => ({}) },
		_http: {
			request: () => {
				if (mode === 'sync') throw error;
				return throwError(() => error);
			}
		}
	});
	const result = service.getEmployeeJobApplication('synthetic');
	await expect(result).rejects.toMatchObject({ status: 429, message: 'Gauzy AI request failed.' });
	await expect(result).rejects.not.toHaveProperty('config');
	const serialized = JSON.stringify(await result.catch((reason: unknown) => reason));
	expect(serialized).not.toContain(error.response.data);
	expect(serialized).not.toContain(error.config.headers.authorization);
});
