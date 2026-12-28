/**
 * Load the entity graph FIRST, as the application does (see payroll-run.resolver.spec.ts).
 */
import '../core/entities/internal';

import { BadRequestException } from '@nestjs/common';
import {
	IPayrollRunUpdateInput,
	PayrollItemCategoryEnum,
	PayrollItemTypeEnum,
	PayrollRunStatusEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { PayrollItem } from '../payroll-item/payroll-item.entity';
import { PayrollRun } from './payroll-run.entity';
import { PayrollRunService } from './payroll-run.service';
import { createPayrollStore, IPayrollStore, payrollRunServiceOver } from './testing/payroll-store.fixtures';

/**
 * An edit and a cancellation are refused once a run is paid. Both read the run, then wrote it back whole, so a run
 * paid between the two went back to the status that had been read: a paid run read as approved, and could be paid
 * again. The write now applies only while the run is still open.
 */

const TENANT = 'tenant-1';
const ORG = 'org-1';
const RUN = 'run-1';

describe('PayrollRunService: an edit or a cancellation applies to a run that is still open', () => {
	let store: IPayrollStore;
	let service: PayrollRunService;

	beforeAll(async () => {
		store = await createPayrollStore();
	});

	afterAll(async () => {
		await store?.dataSource.destroy();
	});

	beforeEach(async () => {
		await store.items.clear();
		await store.runs.clear();
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		service = payrollRunServiceOver(store);
	});

	afterEach(() => jest.restoreAllMocks());

	const givenRun = async (status: PayrollRunStatusEnum) => {
		await store.runs.insert({
			id: RUN,
			tenantId: TENANT,
			organizationId: ORG,
			currency: 'USD',
			status
		} as PayrollRun);
		await store.items.insert({
			tenantId: TENANT,
			organizationId: ORG,
			payrollRunId: RUN,
			employeeId: 'e-1',
			type: PayrollItemTypeEnum.BASIC_SALARY,
			category: PayrollItemCategoryEnum.EARNING,
			amount: 1000
		} as PayrollItem);
	};

	const storedRun = async () => {
		const run = await store.runs.findOneOrFail({ where: { id: RUN } });
		return { status: run.status, paid: run.paidAt != null, currency: run.currency };
	};

	/** Lets `meanwhile` happen right after the next call has read the run, and before that call writes it. */
	const afterTheNextRead = (meanwhile: () => Promise<unknown>) => {
		const read = service.findOneRun.bind(service);

		jest.spyOn(service, 'findOneRun').mockImplementationOnce(
			async (...args: Parameters<PayrollRunService['findOneRun']>) => {
				const run = await read(...args);
				await meanwhile();
				return run;
			}
		);
	};

	describe('updateRun()', () => {
		it('leaves a run paid in between paid, and refuses the edit', async () => {
			await givenRun(PayrollRunStatusEnum.APPROVED);
			afterTheNextRead(() => service.process(RUN, ORG));

			await expect(service.updateRun(RUN, ORG, { currency: 'EUR' })).rejects.toBeInstanceOf(BadRequestException);

			expect(await storedRun()).toEqual({ status: PayrollRunStatusEnum.PAID, paid: true, currency: 'USD' });
		});

		it('keeps the approval given in between, and applies the edit', async () => {
			await givenRun(PayrollRunStatusEnum.PENDING_APPROVAL);
			afterTheNextRead(() => store.runs.update({ id: RUN }, { status: PayrollRunStatusEnum.APPROVED }));

			await service.updateRun(RUN, ORG, { currency: 'EUR' });

			expect(await storedRun()).toEqual({ status: PayrollRunStatusEnum.APPROVED, paid: false, currency: 'EUR' });
		});

		it.each([
			PayrollRunStatusEnum.DRAFT,
			PayrollRunStatusEnum.PENDING_APPROVAL,
			PayrollRunStatusEnum.APPROVED,
			PayrollRunStatusEnum.PROCESSING
		])('still edits a %s run, and answers it with its lines', async (status) => {
			await givenRun(status);

			const edited = await service.updateRun(RUN, ORG, { currency: 'EUR' });

			expect(edited).toMatchObject({ id: RUN, status, currency: 'EUR' });
			expect(edited.items).toHaveLength(1);
			expect(await storedRun()).toEqual({ status, paid: false, currency: 'EUR' });
		});

		it('ignores a member of the body that is no column of a run', async () => {
			await givenRun(PayrollRunStatusEnum.DRAFT);
			const input = { currency: 'EUR', organizationId: ORG, sentTo: 'someone' } as IPayrollRunUpdateInput;

			await expect(service.updateRun(RUN, ORG, input)).resolves.toMatchObject({ currency: 'EUR' });
		});
	});

	describe('cancel()', () => {
		it('leaves a run paid in between paid, and refuses the cancellation', async () => {
			await givenRun(PayrollRunStatusEnum.APPROVED);
			afterTheNextRead(() => service.process(RUN, ORG));

			await expect(service.cancel(RUN, ORG)).rejects.toBeInstanceOf(BadRequestException);

			expect(await storedRun()).toEqual({ status: PayrollRunStatusEnum.PAID, paid: true, currency: 'USD' });
		});

		it('answers a run cancelled in between as cancelled', async () => {
			await givenRun(PayrollRunStatusEnum.DRAFT);
			afterTheNextRead(() => service.cancel(RUN, ORG));

			await expect(service.cancel(RUN, ORG)).resolves.toMatchObject({ status: PayrollRunStatusEnum.CANCELLED });
		});

		it.each([
			PayrollRunStatusEnum.DRAFT,
			PayrollRunStatusEnum.PENDING_APPROVAL,
			PayrollRunStatusEnum.APPROVED,
			PayrollRunStatusEnum.PROCESSING
		])('still cancels a %s run', async (status) => {
			await givenRun(status);

			await expect(service.cancel(RUN, ORG)).resolves.toMatchObject({ status: PayrollRunStatusEnum.CANCELLED });
			expect(await storedRun()).toMatchObject({ status: PayrollRunStatusEnum.CANCELLED, paid: false });
		});
	});
});
