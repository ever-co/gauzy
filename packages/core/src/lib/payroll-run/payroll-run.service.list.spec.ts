/**
 * Load the entity graph FIRST, as the application does (see payroll-run.resolver.spec.ts).
 */
import '../core/entities/internal';

import { IPayrollRunFindInput, PayrollFrequencyEnum, PayrollRunStatusEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { PayrollRun } from './payroll-run.entity';
import { PayrollRunService } from './payroll-run.service';
import { createPayrollStore, IPayrollStore, payrollRunServiceOver } from './testing/payroll-store.fixtures';

/**
 * The list of pay runs is read a page at a time. Several runs can start on the same day (a weekly and a monthly run,
 * or a cancelled run and the one that replaced it), so the day alone does not say which of them comes first.
 */

const TENANT = 'tenant-1';
const ACME = 'org-acme';

const { DRAFT, PAID, CANCELLED } = PayrollRunStatusEnum;
const { WEEKLY, MONTHLY } = PayrollFrequencyEnum;

/** The runs of the store, in the order they were recorded: their ids are in no order. */
const RUNS: Array<[string, string, string, PayrollRunStatusEnum, PayrollFrequencyEnum, string]> = [
	['run-b', TENANT, ACME, PAID, MONTHLY, '2026-01-01'],
	['run-d', TENANT, ACME, CANCELLED, MONTHLY, '2026-01-01'],
	['run-a', TENANT, ACME, PAID, WEEKLY, '2026-01-01'],
	['run-c', TENANT, ACME, PAID, WEEKLY, '2026-01-08'],
	['run-e', TENANT, ACME, DRAFT, MONTHLY, '2026-02-01'],
	['run-other-organization', TENANT, 'org-globex', PAID, MONTHLY, '2026-01-01'],
	['run-other-tenant', 'tenant-2', ACME, PAID, MONTHLY, '2026-01-01']
];

describe('PayrollRunService — the list of pay runs', () => {
	let store: IPayrollStore;
	let service: PayrollRunService;

	beforeAll(async () => {
		store = await createPayrollStore();
		for (const [id, tenantId, organizationId, status, frequency, periodStart] of RUNS) {
			await store.runs.insert({
				id,
				tenantId,
				organizationId,
				status,
				frequency,
				periodStart
			} as unknown as PayrollRun);
		}
		service = payrollRunServiceOver(store);
	});

	afterAll(async () => {
		await store?.dataSource.destroy();
	});

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
	});

	afterEach(() => jest.restoreAllMocks());

	/** The ids of the runs a filter finds, in the order the list answers them. The query sends its days as text. */
	const idsOf = async (filter: Record<string, unknown> = {}) => {
		const { items } = await service.findAllRuns({
			organizationId: ACME,
			...filter
		} as unknown as IPayrollRunFindInput);
		return items.map(({ id }) => id);
	};

	it('answers the newest period first, and the runs that start on the same day in one fixed order', async () => {
		expect(await idsOf()).toEqual(['run-e', 'run-c', 'run-d', 'run-b', 'run-a']);
	});

	it('keeps that order from page to page, so every run is on exactly one of them', async () => {
		const pages = [await idsOf({ page: 1, limit: 3 }), await idsOf({ page: 2, limit: 3 })];

		expect(pages).toEqual([
			['run-e', 'run-c', 'run-d'],
			['run-b', 'run-a']
		]);
	});

	it('compares both ends of the period with the day a run starts', async () => {
		expect(await idsOf({ periodStart: '2026-01-08' })).toEqual(['run-e', 'run-c']);
		expect(await idsOf({ periodEnd: '2026-01-08' })).toEqual(['run-c', 'run-d', 'run-b', 'run-a']);
		expect(await idsOf({ periodStart: '2026-01-02', periodEnd: '2026-01-31' })).toEqual(['run-c']);
	});

	it('narrows by status and frequency', async () => {
		expect(await idsOf({ status: PAID, frequency: MONTHLY })).toEqual(['run-b']);
	});
});
