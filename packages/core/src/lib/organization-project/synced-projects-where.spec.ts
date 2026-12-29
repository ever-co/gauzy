import '../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import { EntityMetadata } from 'typeorm';
import { RequestContext } from '../core/context';
import { OrganizationProjectService } from './organization-project.service';

const TENANT = '6a000000-0000-4000-8000-000000000001';
const OTHER_TENANT = '6a000000-0000-4000-8000-000000000002';
const ORGANIZATION = '6b000000-0000-4000-8000-000000000001';

function entityWith(properties: string[], virtualProperties: string[] = []): EntityMetadata {
	const columns = properties.map((property) => ({
		propertyPath: property,
		databaseName: property,
		isVirtual: false
	}));
	const virtualColumns = virtualProperties.map((property) => ({
		propertyPath: property,
		databaseName: `${property}Id`,
		isVirtual: true
	}));
	return { columns: [...columns, ...virtualColumns] } as unknown as EntityMetadata;
}

const PROJECT = entityWith(['id', 'tenantId', 'organizationId', 'name', 'budget'], ['defaultAssignee']);
const REPOSITORY = entityWith(['id', 'tenantId', 'organizationId', 'name']);

/** The conditions the service adds, on a query that joins the repository or not. */
function conditionsOf(where: Record<string, unknown>, options: { joinsRepository: boolean }) {
	const recorded: { sql: string; parameters?: Record<string, unknown> }[] = [];
	const repositoryJoin = { alias: { name: 'repository' }, metadata: REPOSITORY };
	const query = {
		alias: 'organization_project',
		expressionMap: { joinAttributes: options.joinsRepository ? [repositoryJoin] : [] },
		where: (addConditions: (builder: unknown) => void) => {
			addConditions(query);
			return query;
		},
		andWhere: (sql: string, parameters?: Record<string, unknown>) => {
			recorded.push({ sql, parameters });
			return query;
		}
	};
	const service = Object.create(OrganizationProjectService.prototype);
	service.typeOrmRepository = { metadata: PROJECT };

	let error: unknown;
	try {
		service.addWhereConditions(query, { where });
	} catch (thrown) {
		error = thrown;
	}
	return { recorded, error };
}

describe('the conditions of the synced projects list (GET /organization-projects/synced)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('applies the organization and the tenant to the project and to its repository', () => {
		const where = { organizationId: ORGANIZATION, tenantId: TENANT };

		const { recorded, error } = conditionsOf(where, { joinsRepository: true });

		expect(error).toBeUndefined();
		expect(recorded).toEqual([
			{ sql: '"organization_project"."tenantId" = :tenantId', parameters: { tenantId: TENANT } },
			{ sql: '"repository"."tenantId" = :tenantId', parameters: { tenantId: TENANT } },
			{
				sql: '"organization_project"."organizationId" = :callerCondition0',
				parameters: { callerCondition0: ORGANIZATION }
			},
			{ sql: '"repository"."organizationId" = :callerCondition0', parameters: { callerCondition0: ORGANIZATION } },
			{ sql: '"organization_project"."tenantId" = :callerCondition1', parameters: { callerCondition1: TENANT } },
			{ sql: '"repository"."tenantId" = :callerCondition1', parameters: { callerCondition1: TENANT } },
			{ sql: '"organization_project"."repositoryId" IS NOT NULL', parameters: undefined }
		]);
	});

	it("keeps the credential's tenant bound when the caller names another one", () => {
		const { recorded } = conditionsOf({ tenantId: OTHER_TENANT }, { joinsRepository: true });

		const boundTenants = recorded.map(({ parameters }) => parameters?.['tenantId']).filter(Boolean);
		expect(boundTenants).toEqual([TENANT, TENANT]);
	});

	it.each([
		['holds a double quote', 'na"me'],
		['is no column', 'unknown'],
		['is an operator', '$or'],
		['is a relation', 'defaultAssignee']
	])('refuses a key that %s, before it adds a condition', (_label, key) => {
		for (const joinsRepository of [true, false]) {
			const { recorded, error } = conditionsOf({ organizationId: ORGANIZATION, [key]: 'x' }, { joinsRepository });

			expect(error).toBeInstanceOf(BadRequestException);
			expect(recorded).toEqual([]);
		}
	});

	it('refuses a column the joined repository does not have, and keeps it when none is joined', () => {
		const joined = conditionsOf({ budget: '10' }, { joinsRepository: true });
		const notJoined = conditionsOf({ budget: '10' }, { joinsRepository: false });

		expect(joined.error).toBeInstanceOf(BadRequestException);
		expect(joined.recorded).toEqual([]);
		expect(notJoined.recorded).toContainEqual({
			sql: '"organization_project"."budget" = :callerCondition0',
			parameters: { callerCondition0: '10' }
		});
	});

	it.each([
		['an object', { $ne: ORGANIZATION }],
		['a list', [ORGANIZATION]]
	])('refuses %s as a value', (_label, value) => {
		const { recorded, error } = conditionsOf({ organizationId: value }, { joinsRepository: true });

		expect(error).toBeInstanceOf(BadRequestException);
		expect(recorded).toEqual([]);
	});
});
