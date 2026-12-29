import '../core/entities/internal';

import { Brackets } from 'typeorm';
import { RolesEnum } from '@gauzy/contracts';
import { CrudService } from '../core/crud/crud.service';
import { RequestContext } from '../core/context';
import { MultiORMEnum } from '../core/utils';
import { asTenantUser, createTenantFixture } from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { TimeOffRequestService } from './time-off-request.service';

/**
 * The time off page builds its own query, which the CRUD base's organization scope never reaches, and a `where` that
 * carries `sentTo` may name no organization. The page used to answer the time off of every organization of the tenant
 * then. It is kept to the caller's organization, on both ORMs; a tenant admin still reads every organization.
 */
describe('TimeOffRequestService.pagination, the organization it is kept to', () => {
	const fixture = createTenantFixture();
	const WITHOUT_ORGANIZATION = { sentTo: 'x' };

	let restore: () => void;

	beforeEach(() => {
		({ restore } = asTenantUser(fixture));
	});

	afterEach(() => {
		restore();
		jest.restoreAllMocks();
	});

	const asAdmin = () =>
		jest.spyOn(RequestContext, 'hasRoles').mockImplementation((roles) => roles.includes(RolesEnum.ADMIN));

	describe('MikroORM', () => {
		const ownOrganization = [
			{ $or: [{ organizationId: fixture.organizationId }, { organizationId: null }] }
		];

		let findAndCount: jest.Mock;

		const criteriaOf = async (where: Record<string, unknown>) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const repository = { metadata: { tableName: 'time_off_request' } } as any;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const service = new TimeOffRequestService(repository, { findAndCount } as any, {} as any);
			await service.pagination({ where });
			return findAndCount.mock.calls[0][0];
		};

		beforeEach(() => {
			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
			findAndCount = jest.fn().mockResolvedValue([[], 0]);
		});

		it("answers the caller's organization when the request names none", async () => {
			const criteria = await criteriaOf(WITHOUT_ORGANIZATION);

			expect(criteria.tenantId).toBe(fixture.tenantId);
			expect(criteria.$and).toEqual(ownOrganization);
		});

		it('keeps the organization the request names, beside the scope', async () => {
			const criteria = await criteriaOf({ organizationId: fixture.organizationId });

			expect(criteria.organizationId).toBe(fixture.organizationId);
			expect(criteria.$and).toEqual(ownOrganization);
		});

		it('leaves a tenant admin every organization', async () => {
			asAdmin();

			const criteria = await criteriaOf(WITHOUT_ORGANIZATION);

			expect(criteria).not.toHaveProperty('$and');
			expect(criteria).not.toHaveProperty('organizationId');
		});
	});

	describe('TypeORM', () => {
		/** The conditions on the organization the page adds, with their parameters. */
		const conditionsOf = async (where: Record<string, unknown>): Promise<[string, Record<string, unknown>][]> => {
			const brackets: Brackets[] = [];
			const qb = {
				alias: 'time_off_request',
				andWhere: jest.fn((condition: unknown) => {
					if (condition instanceof Brackets) {
						brackets.push(condition);
					}
				})
			};
			const query = {
				alias: 'time_off_request',
				setFindOptions: jest.fn(),
				leftJoin: jest.fn(),
				where: jest.fn((callback: (builder: typeof qb) => void) => callback(qb)),
				getManyAndCount: jest.fn().mockResolvedValue([[], 0])
			};
			const repository = {
				metadata: { tableName: 'time_off_request' },
				createQueryBuilder: jest.fn().mockReturnValue(query)
			};
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const service = new TimeOffRequestService(repository as any, {} as any, {} as any);
			await service.pagination({ where });

			const conditions: [string, Record<string, unknown>][] = [];
			const record = (condition: unknown, parameters: Record<string, unknown>) => {
				if (typeof condition === 'string' && condition.includes('organizationId')) {
					conditions.push([condition, parameters]);
				}
			};
			const web = { where: jest.fn(record), andWhere: jest.fn(record), orWhere: jest.fn(record) };
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			brackets.forEach((bracket) => bracket.whereFactory(web as any));
			return conditions;
		};

		beforeEach(() => {
			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		});

		it("answers the caller's organization when the request names none", async () => {
			const conditions = await conditionsOf(WITHOUT_ORGANIZATION);

			expect(conditions).toHaveLength(1);
			expect(conditions[0][0]).toMatch(/^\(.*= :boundaryOrganizationId OR .* IS NULL\)$/);
			expect(conditions[0][1]).toEqual({ boundaryOrganizationId: fixture.organizationId });
		});

		it('keeps the organization the request names, beside the scope', async () => {
			const conditions = await conditionsOf({ organizationId: fixture.organizationId });

			expect(conditions.map(([, parameters]) => parameters)).toEqual([
				{ boundaryOrganizationId: fixture.organizationId },
				{ organizationId: fixture.organizationId }
			]);
		});

		it('leaves a tenant admin every organization', async () => {
			asAdmin();

			await expect(conditionsOf(WITHOUT_ORGANIZATION)).resolves.toEqual([]);
		});
	});
});
