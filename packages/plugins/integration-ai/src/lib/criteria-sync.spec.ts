import { GauzyAIService } from './gauzy-ai.service';
import { RequestContext } from '@gauzy/core';

jest.mock('@gauzy/contracts', () => ({
	IntegrationEnum: { GAUZY_AI: 'GAUZY_AI' },
	PermissionsEnum: { ORG_JOB_MATCHING_VIEW: 'matching', CHANGE_SELECTED_EMPLOYEE: 'select' }
}));
jest.mock('@gauzy/core', () => ({
	RequestContext: {
		currentEmployeeId: jest.fn(),
		currentTenantId: jest.fn(),
		currentOrganizationId: jest.fn(),
		hasPermission: jest.fn()
	}
}));
jest.mock('@apollo/client/core', () => ({}));

const scope = { tenantId: 'tenant', organizationId: 'org', employeeId: 'staff' };
const active = { isActive: true, isArchived: false };
const employee = { ...active, ...scope, id: 'staff', user: { hash: 'private-hash', email: 'private-email' } };
const row = {
	...active,
	...scope,
	keyword: 'synthetic',
	categoryId: 'category-a',
	extra: 'private-data',
	category: { id: 'category-a', name: 'category', tenantId: scope.tenantId, organizationId: scope.organizationId }
};
const grant = { ...scope, appId: 'fixture-client', origin: 'https://example.test', expires: 4102444800 };
const env = process.env;
const header = { protocol: 'criteria-v1', revision: 'a'.repeat(64) };
const access = {
	apiKey: grant.appId,
	apiSecret: 'synthetic-only',
	openAiSecretKey: 'private-provider',
	bearerTokenApi: 'private-user'
};

function connection() {
	const owner = { tenantId: scope.tenantId, organizationId: scope.organizationId };
	return {
		id: 'connection',
		name: 'GAUZY_AI',
		...active,
		...owner,
		settings: Object.entries(access).map(([settingsName, settingsValue]) => ({
			...owner,
			...active,
			integrationId: 'connection',
			settingsName,
			settingsValue
		}))
	};
}

function fixture() {
	const mutate = jest.fn();
	const warn = jest.fn();
	const credentials = jest.fn().mockResolvedValue(connection());
	const defaults = jest.fn(() => access);
	const service = Object.assign(Object.create(GauzyAIService.prototype), {
		_client: { mutate },
		_logger: { warn },
		_configService: { get: () => grant.origin + '/api' },
		integrationTenants: { findIntegrationTenantSettings: credentials },
		_requestConfigProvider: { getConfig: defaults }
	});
	const send = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('private-failure'));
	const load = jest.fn(() => Promise.resolve([row]));
	const sync = () => service.replaceEmployeeSearchCriteria(employee, load);
	return { send, load, sync, mutate, service, warn, credentials, defaults };
}

beforeEach(() => {
	process.env = { ...env, GAUZY_AI_CRITERIA_SYNC_SCOPES: JSON.stringify([grant]) };
	jest.mocked(RequestContext.currentTenantId).mockReturnValue(scope.tenantId);
	jest.mocked(RequestContext.currentEmployeeId).mockReturnValue(scope.employeeId);
	jest.mocked(RequestContext.currentOrganizationId).mockReturnValue(scope.organizationId);
	jest.mocked(RequestContext.hasPermission).mockReturnValue(true);
});

afterEach(() => {
	process.env = env;
	jest.restoreAllMocks();
});

it('stays local without a grant and refuses legacy snapshots without sending employee hashes', async () => {
	const { sync, service, send, load, credentials, mutate } = fixture();
	await expect(service.syncGauzyEmployeeJobSearchCriteria(employee, [row])).resolves.toBe(false);
	delete process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES;
	await expect(sync()).resolves.toBe('disabled');
	await expect(service.syncGauzyEmployeeJobSearchCriteria(employee, [row])).resolves.toBe(false);
	expect(credentials).not.toHaveBeenCalled();
	expect(load).not.toHaveBeenCalled();
	expect(send).not.toHaveBeenCalled();
	expect(mutate).not.toHaveBeenCalled();
});

it.each([
	'absent',
	'failed',
	'other tenant',
	'other org',
	'inactive',
	'duplicate',
	'missing',
	'foreign key',
	'revoked key'
])('refuses %s integration credentials without using matching default keys', async (reason) => {
	const { sync, send, credentials, defaults, load } = fixture();
	const integration = connection();
	if (reason === 'other tenant') integration.tenantId = 'other';
	if (reason === 'other org') integration.organizationId = 'other';
	if (reason === 'inactive') integration.isArchived = true;
	if (reason === 'duplicate') integration.settings.push(integration.settings[0]);
	if (reason === 'missing') integration.settings = [];
	if (reason === 'foreign key') integration.settings[0].integrationId = 'another';
	if (reason === 'revoked key') integration.settings[1].isActive = false;
	if (reason === 'failed') credentials.mockRejectedValueOnce(new Error('private-error'));
	else credentials.mockResolvedValueOnce(reason === 'absent' ? null : integration);
	await expect(sync()).resolves.toBe(false);
	expect(send).not.toHaveBeenCalled();
	expect(defaults).not.toHaveBeenCalled();
	expect(load).not.toHaveBeenCalled();
});

it('rechecks the live connection after reading the snapshot and aborts if the organization disconnects', async () => {
	const { sync, send, load, credentials, defaults } = fixture();
	send.mockResolvedValueOnce(Response.json(header));
	credentials.mockResolvedValueOnce(connection()).mockResolvedValueOnce(null);
	await expect(sync()).resolves.toBe(false);
	expect(credentials).toHaveBeenCalledTimes(2);
	expect(credentials).toHaveBeenCalledWith({ tenantId: 'tenant', organizationId: 'org', name: 'GAUZY_AI' });
	expect(load).toHaveBeenCalledTimes(1);
	expect(send).toHaveBeenCalledTimes(1);
	expect(defaults).not.toHaveBeenCalled();
});

it('rechecks actor access after an asynchronous credential lookup', async () => {
	const { sync, send, credentials, load } = fixture();
	credentials.mockImplementationOnce(() => {
		jest.mocked(RequestContext.hasPermission).mockReturnValue(false);
		return Promise.resolve(connection());
	});
	await expect(sync()).resolves.toBe(false);
	expect(credentials).toHaveBeenCalledTimes(1);
	expect(load).not.toHaveBeenCalled();
	expect(send).not.toHaveBeenCalled();
});

it('allows an explicitly authorized empty set and requires an exact zero receipt', async () => {
	const { sync, send, load } = fixture();
	load.mockResolvedValueOnce([]);
	send.mockResolvedValueOnce(Response.json(header)).mockResolvedValueOnce(
		Response.json({ ...header, appliedCount: 0 })
	);
	await expect(sync()).resolves.toBe(true);
	expect(JSON.parse(String(send.mock.calls[1][1]?.body)).criteria).toEqual([]);
});

it('reads fresh approved criteria after obtaining a revision and sends only bounded fields and integration headers', async () => {
	const { sync, send, load, mutate, defaults } = fixture();
	send.mockResolvedValueOnce(Response.json(header)).mockResolvedValueOnce(
		Response.json({ ...header, appliedCount: 1 })
	);
	await expect(sync()).resolves.toBe(true);
	expect(send).toHaveBeenCalledTimes(2);
	expect(send.mock.invocationCallOrder[0]).toBeLessThan(load.mock.invocationCallOrder[0]);
	expect(load.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[1]);
	const [target, init] = send.mock.calls[1];
	expect(target).toBe(grant.origin + '/api/employee/job/search-criteria');
	expect(init).toMatchObject({ method: 'PUT', redirect: 'error' });
	expect(init?.headers).toEqual({
		'Content-Type': 'application/json',
		'X-APP-ID': access.apiKey,
		'X-API-KEY': access.apiSecret
	});
	expect(defaults).not.toHaveBeenCalled();
	expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual(scope);
	expect(JSON.parse(String(init?.body))).toEqual({
		...scope,
		revision: header.revision,
		criteria: [{ keyword: 'synthetic', category: 'category', categoryId: 'category-a' }]
	});
	expect(JSON.stringify(send.mock.calls)).not.toContain('private-');
	expect(mutate).not.toHaveBeenCalled();
});

it.each(['permissions', 'employee', 'tenant', 'org', 'expired', 'duplicate', 'origin', 'client', 'malformed'])(
	'refuses %s before reading criteria or dispatching a revision request',
	async (reason) => {
		const { sync, send, load, credentials } = fixture();
		if (reason === 'permissions') jest.mocked(RequestContext.hasPermission).mockReturnValue(false);
		if (reason === 'employee') {
			jest.mocked(RequestContext.currentEmployeeId).mockReturnValue('different');
			jest.mocked(RequestContext.hasPermission).mockImplementation((p) => String(p) === 'matching');
		}
		if (reason === 'tenant') jest.mocked(RequestContext.currentTenantId).mockReturnValue('another');
		if (reason === 'org') jest.mocked(RequestContext.currentOrganizationId).mockReturnValue('another');
		if (reason === 'expired')
			process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES = JSON.stringify([{ ...grant, expires: 0 }]);
		if (reason === 'duplicate') process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES = JSON.stringify([grant, grant]);
		if (reason === 'origin')
			process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES = JSON.stringify([{ ...grant, origin: 'https://other.example' }]);
		if (reason === 'client') {
			const other = connection();
			other.settings[0].settingsValue = 'other';
			credentials.mockResolvedValueOnce(other);
		}
		if (reason === 'malformed') process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES = '{';
		await expect(sync()).resolves.toBe(false);
		expect(load).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	}
);

it.each([{}, { ...header, revision: 'malformed' }, { ...header, protocol: 'old' }])(
	'does not send criteria to a legacy or incompatible server',
	async (response) => {
		const { sync, send, load, mutate } = fixture();
		send.mockResolvedValueOnce(Response.json(response));
		await expect(sync()).resolves.toBe(false);
		expect(load).not.toHaveBeenCalled();
		expect(send).toHaveBeenCalledTimes(1);
		expect(mutate).not.toHaveBeenCalled();
	}
);

it.each(['employeeId', 'organizationId', 'tenantId', 'categoryId', 'revoked'])(
	'denies a snapshot after %s changes',
	async (key) => {
		const { sync, send, load } = fixture();
		send.mockResolvedValueOnce(Response.json(header));
		load.mockImplementationOnce(() => {
			if (key === 'revoked') process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES = '[]';
			return Promise.resolve([{ ...row, [key]: 'other' }]);
		});
		await expect(sync()).resolves.toBe(false);
		expect(send).toHaveBeenCalledTimes(1);
	}
);

it('does not disclose a cross-tenant relation in an otherwise authorized snapshot', async () => {
	const { sync, send, load } = fixture();
	send.mockResolvedValueOnce(Response.json(header));
	load.mockResolvedValueOnce([
		{ ...row, category: { ...row.category, tenantId: 'other', name: 'private-category' } }
	]);
	await expect(sync()).resolves.toBe(false);
	expect(send).toHaveBeenCalledTimes(1);
	expect(JSON.stringify(send.mock.calls)).not.toContain('private-category');
});

it.each([{}, { ...header, appliedCount: 0 }, { ...header, appliedCount: 1, revision: 'b'.repeat(64) }, 409, 502])(
	'reports missing confirmation and never retries a stale or failed replacement',
	async (receipt) => {
		const { sync, send, warn, mutate } = fixture();
		send.mockResolvedValueOnce(Response.json(header)).mockResolvedValueOnce(
			typeof receipt === 'number'
				? Response.json({ error: 'private-error' }, { status: receipt })
				: Response.json(receipt)
		);
		await expect(sync()).resolves.toBe(false);
		expect(send).toHaveBeenCalledTimes(2);
		expect(mutate).not.toHaveBeenCalled();
		expect(JSON.stringify(warn.mock.calls)).not.toContain('private-');
	}
);
