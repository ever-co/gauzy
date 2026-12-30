/**
 * Load the entity graph FIRST, as the application does (see payroll-run.resolver.spec.ts).
 */
import '../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { PayrollItemCategoryEnum, PayrollItemTypeEnum, PayrollRunStatusEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { Organization, UserOrganization } from '../core/entities/internal';
import { PayrollRun } from './payroll-run.entity';
import { PayrollRunService } from './payroll-run.service';
import { createPayrollStore, IPayrollStore, payrollRunServiceOver } from './testing/payroll-store.fixtures';

/**
 * The single-run payroll routes and the statistics name their organization as a bare `?organizationId=`, which no
 * DTO rule checks. The service applies the organization boundary to it: a tenant admin reaches every organization,
 * anyone else only the one of their token.
 */

const TENANT = 'tenant-1';
const USER = 'user-1';
const OWN_ORG = 'org-own';
const OTHER_ORG = 'org-other';
const OWN_RUN = 'run-own';
const OTHER_RUN = 'run-other';
const OTHER_ITEM = '00000000-0000-4000-8000-000000000001';

describe('PayrollRunService — the organization boundary', () => {
	let store: IPayrollStore;
	let service: PayrollRunService;
	/** The organizations of the tenant and the caller's memberships, as the lookups of the boundary see them. */
	let organizations: string[];
	let memberships: string[];

	beforeAll(async () => {
		store = await createPayrollStore();
	});

	afterAll(async () => {
		await store?.dataSource.destroy();
	});

	beforeEach(async () => {
		await store.items.clear();
		await store.runs.clear();
		for (const [id, organizationId, status] of [
			[OWN_RUN, OWN_ORG, PayrollRunStatusEnum.PENDING_APPROVAL],
			[OTHER_RUN, OTHER_ORG, PayrollRunStatusEnum.PENDING_APPROVAL]
		]) {
			await store.runs.insert({ id, tenantId: TENANT, organizationId, status, currency: 'USD' } as PayrollRun);
		}
		await store.items.insert({
			id: OTHER_ITEM,
			tenantId: TENANT,
			organizationId: OTHER_ORG,
			payrollRunId: OTHER_RUN,
			employeeId: 'employee-other',
			type: PayrollItemTypeEnum.BASIC_SALARY,
			category: PayrollItemCategoryEnum.EARNING,
			amount: 5000
		} as any);

		organizations = [OWN_ORG, OTHER_ORG];
		memberships = [OWN_ORG];
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(USER);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(OWN_ORG);
		jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
		// The store holds no organizations or memberships: answer the two lookups of the boundary here.
		jest.spyOn(store.runs.manager, 'count').mockImplementation((async (entity: unknown, options: any) => {
			// Both lookups must be scoped to the caller's tenant: a row of another tenant never counts.
			if (options?.where?.tenantId !== TENANT) {
				return 0;
			}
			const organizationId = options?.where?.organizationId ?? options?.where?.id;
			if (entity === UserOrganization) {
				return options?.where?.userId === USER && memberships.includes(organizationId) ? 1 : 0;
			}
			if (entity === Organization) {
				return organizations.includes(organizationId) ? 1 : 0;
			}
			throw new Error(`unexpected count of ${String(entity)}`);
		}) as any);
		service = payrollRunServiceOver(store, { organizationBoundary: true });
	});

	afterEach(() => jest.restoreAllMocks());

	const statusOf = async (id: string) => (await store.runs.findOneByOrFail({ id })).status;

	describe('a member with a payroll role, signed in to their own organization', () => {
		it('reads and moves the runs of their own organization', async () => {
			expect((await service.findOneRun(OWN_RUN, OWN_ORG)).id).toBe(OWN_RUN);
			await expect(service.getStatistics(OWN_ORG)).resolves.toEqual([]);
			await expect(service.getSummaryByRun(OWN_RUN, OWN_ORG)).resolves.toEqual([]);

			// (the store does not map the approval columns, so the run is moved by cancelling it)
			await service.cancel(OWN_RUN, OWN_ORG);
			expect(await statusOf(OWN_RUN)).toBe(PayrollRunStatusEnum.CANCELLED);
		});

		it('cannot read another organization of the tenant by naming it', async () => {
			await expect(service.findOneRun(OTHER_RUN, OTHER_ORG)).rejects.toBeInstanceOf(ForbiddenException);
			await expect(service.getStatistics(OTHER_ORG)).rejects.toBeInstanceOf(ForbiddenException);
			await expect(service.getSummaryByRun(OTHER_RUN, OTHER_ORG)).rejects.toBeInstanceOf(ForbiddenException);
		});

		it('cannot approve, cancel, update or trim the runs of another organization', async () => {
			await expect(service.approve(OTHER_RUN, OTHER_ORG)).rejects.toBeInstanceOf(ForbiddenException);
			await expect(service.cancel(OTHER_RUN, OTHER_ORG)).rejects.toBeInstanceOf(ForbiddenException);
			await expect(service.updateRun(OTHER_RUN, OTHER_ORG, { notes: 'x' } as any)).rejects.toBeInstanceOf(
				ForbiddenException
			);
			await expect(service.removeItem(OTHER_RUN, OTHER_ITEM, OTHER_ORG)).rejects.toBeInstanceOf(
				ForbiddenException
			);

			expect(await statusOf(OTHER_RUN)).toBe(PayrollRunStatusEnum.PENDING_APPROVAL);
			expect(await store.items.countBy({ id: OTHER_ITEM })).toBe(1);
		});

		it('cannot reach another organization they belong to without switching to it', async () => {
			memberships = [OWN_ORG, OTHER_ORG];

			await expect(service.findOneRun(OTHER_RUN, OTHER_ORG)).rejects.toBeInstanceOf(ForbiddenException);
		});

		it('cannot reach the organization of their token once they no longer belong to it', async () => {
			memberships = [];

			await expect(service.findOneRun(OWN_RUN, OWN_ORG)).rejects.toBeInstanceOf(ForbiddenException);
		});
	});

	describe('a tenant admin', () => {
		beforeEach(() => {
			(RequestContext.hasRoles as jest.Mock).mockImplementation((roles: RolesEnum[]) =>
				roles.includes(RolesEnum.ADMIN)
			);
		});

		it('reaches every organization of the tenant', async () => {
			expect((await service.findOneRun(OTHER_RUN, OTHER_ORG)).id).toBe(OTHER_RUN);
			await expect(service.getStatistics(OTHER_ORG)).resolves.toEqual([]);
		});

		it('does not reach an organization that is not in the tenant', async () => {
			await expect(service.getStatistics('org-elsewhere')).rejects.toBeInstanceOf(ForbiddenException);
		});
	});
});
