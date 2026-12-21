import type { IEmployee, IEmployeeUpworkJobsSearchCriterion, IIntegrationTenant } from '@gauzy/contracts';
import { IntegrationEnum, PermissionsEnum } from '@gauzy/contracts';
import { type IntegrationTenantService, RequestContext } from '@gauzy/core';
import type { IConfigurationOptions } from './configuration.interface';

export type LoadCriteria = () => Promise<IEmployeeUpworkJobsSearchCriterion[]>;

function identifier(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
}

function requireApproval(ok: unknown): asserts ok {
	if (!ok) throw new Error('Criteria synchronization not authorized or not confirmed.');
}

function credential(connection: IIntegrationTenant, name: string): string {
	const matches = connection.settings?.filter((item) => item.settingsName === name);
	requireApproval(matches?.length === 1);
	const key = matches[0];
	requireApproval(
		key.tenantId === connection.tenantId &&
			key.organizationId === connection.organizationId &&
			key.integrationId === connection.id &&
			key.isActive === true &&
			key.isArchived === false &&
			!key.deletedAt &&
			typeof key.settingsValue === 'string' &&
			key.settingsValue.trim()
	);
	return key.settingsValue;
}

/**
 * Resolve only the authenticated organization's active integration, after the grant check.
 * The ordinary request provider can use application defaults and cached settings. Neither
 * may authorize a transfer if an organization disconnects or its lookup fails.
 */
export async function criteriaCredentials(integrations: IntegrationTenantService, employee: IEmployee) {
	const { tenantId, organizationId } = employee;
	requireApproval(identifier(tenantId) && identifier(organizationId));
	const name = IntegrationEnum.GAUZY_AI;
	const connection = await integrations.findIntegrationTenantSettings({ tenantId, organizationId, name });
	requireApproval(
		connection?.id &&
			connection.name === name &&
			connection.tenantId === tenantId &&
			connection.organizationId === organizationId &&
			connection.isActive === true &&
			connection.isArchived === false &&
			!connection.deletedAt
	);
	return { apiKey: credential(connection, 'apiKey'), apiSecret: credential(connection, 'apiSecret') };
}

interface CriteriaScope {
	employeeId: string;
	organizationId: string;
	tenantId: string;
}

function requireEmployee(scope: CriteriaScope, employee: IEmployee) {
	requireApproval(
		Object.values(scope).every(identifier) &&
			employee.id === scope.employeeId &&
			employee.tenantId === scope.tenantId &&
			employee.organizationId === scope.organizationId &&
			employee.isActive === true &&
			employee.isArchived === false
	);
}

function requireActor(scope: CriteriaScope) {
	requireApproval(
		RequestContext.currentTenantId() === scope.tenantId &&
			RequestContext.currentOrganizationId() === scope.organizationId &&
			RequestContext.hasPermission(PermissionsEnum.ORG_JOB_MATCHING_VIEW) &&
			(RequestContext.currentEmployeeId() === scope.employeeId ||
				RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE))
	);
}

function policyFor(scope: CriteriaScope) {
	const grants = JSON.parse(process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES ?? '[]');
	requireApproval(Array.isArray(grants));
	const matches = grants.filter(
		(p) =>
			p?.tenantId === scope.tenantId &&
			p.organizationId === scope.organizationId &&
			p.employeeId === scope.employeeId
	);
	requireApproval(matches.length <= 1);
	return matches[0];
}

/**
 * The opt-in scope pins tenantId, organizationId and employeeId to an appId and HTTPS origin,
 * with expires in Unix seconds. Older servers must never trigger provisioning or a CRUD fallback.
 */
export async function replaceCriteria(
	employee: IEmployee,
	load: LoadCriteria,
	endpoint: string,
	credentials: () => IConfigurationOptions | Promise<IConfigurationOptions>
): Promise<true | 'disabled'> {
	const scope = { tenantId: employee.tenantId, organizationId: employee.organizationId, employeeId: employee.id };
	const approval = policyFor(scope);
	if (!approval) return 'disabled';

	const url = new URL(endpoint);
	requireApproval(
		url.protocol === 'https:' &&
			url.origin === approval.origin &&
			!url.search &&
			!url.hash &&
			!url.username &&
			!url.password &&
			url.pathname.replace(/\/$/, '') === '/api'
	);
	const base = url.origin + '/api/employee/job/search-criteria';
	const authorize = () => {
		requireEmployee(scope, employee);
		requireActor(scope);
		const grant = policyFor(scope);
		requireApproval(
			typeof grant?.appId === 'string' &&
				grant.origin === url.origin &&
				grant.appId === approval.appId &&
				Number.isSafeInteger(grant.expires) &&
				grant.expires > Date.now() / 1000
		);
		return grant.appId;
	};

	const request = async (method: 'POST' | 'PUT', data: object) => {
		authorize();
		const { apiKey, apiSecret } = await credentials();
		// Authorization may have changed during the lookup. Never forward a bearer or model key.
		requireApproval(apiKey && apiSecret && authorize() === apiKey);
		const response = await globalThis.fetch(method === 'POST' ? base + '/revision' : base, {
			method,
			headers: { 'Content-Type': 'application/json', 'X-APP-ID': apiKey, 'X-API-KEY': apiSecret },
			redirect: 'error',
			signal: AbortSignal.timeout(10000),
			body: JSON.stringify(data)
		});
		requireApproval(response.status === 200);
		const result = (await response.json()) as { protocol?: unknown; revision?: unknown; appliedCount?: unknown };
		requireApproval(
			result?.protocol === 'criteria-v1' &&
				typeof result.revision === 'string' &&
				/^[0-9a-f]{64}$/.test(result.revision)
		);
		return result;
	};

	// Acquire a revision BEFORE reading a fresh local snapshot. Delayed handlers cannot replay a
	// captured preset, and a concurrent writer invalidates our revision before a destructive write.
	const { revision } = await request('POST', scope);
	authorize();
	const source = await load();
	requireApproval(Array.isArray(source) && source.length <= 200);
	const criteria = source.map((row) => {
		requireApproval(
			row.employeeId === scope.employeeId &&
				row.tenantId === scope.tenantId &&
				row.organizationId === scope.organizationId &&
				row.isActive === true &&
				row.isArchived === false
		);
		// A referenced category or occupation may be tenant-wide, never another tenant's or organization's.
		for (const reference of [row.category, row.occupation]) {
			if (reference)
				requireApproval(
					reference.tenantId === scope.tenantId &&
						(reference.organizationId == null || reference.organizationId === scope.organizationId)
				);
		}
		requireApproval(
			(row.categoryId ?? null) === (row.category?.id ?? null) &&
				(row.occupationId ?? null) === (row.occupation?.id ?? null)
		);
		const projected = {
			keyword: row.keyword,
			jobType: row.jobType,
			category: row.category?.name,
			categoryId: row.categoryId,
			occupation: row.occupation?.name,
			occupationId: row.occupationId
		};
		const fields = Object.entries(projected).filter(([, value]) => value != null && value !== '');
		requireApproval(
			fields.length &&
				fields.every(([, value]) => typeof value === 'string' && value.trim() && value.length <= 255)
		);
		return Object.fromEntries(fields);
	});
	const receipt = await request('PUT', { ...scope, revision, criteria });
	requireApproval(receipt.revision === revision && receipt.appliedCount === criteria.length);
	return true;
}
