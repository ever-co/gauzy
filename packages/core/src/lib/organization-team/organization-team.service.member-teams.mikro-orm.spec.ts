import '../core/entities/internal';

import { knex, Knex } from 'knex';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { MultiORMEnum } from '../core/utils';
import { OrganizationTeamService } from './organization-team.service';

/**
 * The teams an employee reads under MikroORM. The query for the employee's own memberships was written for
 * PostgreSQL alone, so on SQLite and MySQL an employee's list of teams answered 500.
 */
describe('OrganizationTeamService.findAll under MikroORM: the teams an employee belongs to', () => {
	const MINE = 'employee-1';
	let database: Knex;
	let findAndCount: jest.Mock;
	let service: OrganizationTeamService;

	const membership = (organizationTeamId: string, stated: object = {}) => ({
		organizationTeamId,
		employeeId: MINE,
		tenantId: 'tenant-1',
		organizationId: 'org-1',
		isActive: true,
		isArchived: false,
		deletedAt: null,
		...stated
	});

	beforeAll(async () => {
		database = knex({ client: 'better-sqlite3', connection: ':memory:', useNullAsDefault: true });
		await database.schema.createTable('organization_team_employee', (table) => {
			table.string('organizationTeamId');
			table.string('employeeId');
			table.string('tenantId');
			table.string('organizationId');
			table.boolean('isActive');
			table.boolean('isArchived');
			table.dateTime('deletedAt');
		});
		await database('organization_team_employee').insert([
			membership('team-a'),
			membership('team-a'),
			membership('team-left', { deletedAt: '2026-01-01' }),
			membership('team-archived', { isArchived: true }),
			membership('team-of-another', { employeeId: 'employee-2' }),
			membership('team-of-another-tenant', { tenantId: 'tenant-2' }),
			membership('team-of-another-organization', { organizationId: 'org-2' })
		]);
	});

	afterAll(async () => {
		await database?.destroy();
	});

	beforeEach(() => {
		jest.spyOn(TenantAwareCrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(MINE);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(false);

		findAndCount = jest.fn().mockResolvedValue([[], 0]);
		service = Object.create(OrganizationTeamService.prototype);
		jest.spyOn(service as any, 'assertRelationsPermitted').mockReturnValue(undefined);
		Object.assign(service, {
			mikroOrmOrganizationTeamRepository: { findAndCount },
			mikroOrmOrganizationTeamEmployeeRepository: { getKnex: () => database }
		});
	});

	afterEach(() => jest.restoreAllMocks());

	it('reads the teams of the employee once each, without those of others and those the employee left', async () => {
		await service.findAll({ where: { organizationId: 'org-1' } } as any);

		const [where] = findAndCount.mock.calls[0];
		expect(JSON.stringify(where)).toContain('{"$in":["team-a"]}');
	});
});
