import '../../core/entities/internal';

import { ValidationPipe } from '@nestjs/common';
import { OrganizationBelongsToUserConstraint } from '../../shared/validators/constraints/organization-belongs-to-user.constraint';
import { CreatePayrollItemDTO } from './create-payroll-item.dto';
import { CreatePayrollRunDTO } from './create-payroll-run.dto';
import { UpdatePayrollItemDTO } from './payroll-item.dto';
import { UpdatePayrollRunDTO } from './update-payroll-run.dto';

/** The bodies the payroll pages send (`payroll-run-api.service.ts` of payroll-ui), through the pipe of the endpoints. */
describe('payroll run DTOs — the bodies of the payroll pages', () => {
	const organizationId = '7a000000-0000-4000-8000-0000000000a1';
	const details = {
		periodStart: '2026-12-01',
		periodEnd: '2026-12-31',
		payDate: '2026-12-30',
		frequency: 'MONTHLY',
		currency: 'EUR'
	};
	const line = {
		employeeId: '7a000000-0000-4000-8000-0000000000e1',
		type: 'BONUS',
		category: 'EARNING',
		amount: 100.5
	};

	beforeEach(() => {
		jest.spyOn(OrganizationBelongsToUserConstraint.prototype, 'validate').mockResolvedValue(true);
	});
	afterEach(() => jest.restoreAllMocks());

	const received = async (metatype: new () => object, body: object) => ({
		...(await new ValidationPipe({ transform: true, whitelist: true }).transform(body, { type: 'body', metatype }))
	});

	it.each([
		['a new run', CreatePayrollRunDTO, { organizationId, ...details }],
		['a new run with notes', CreatePayrollRunDTO, { organizationId, ...details, notes: 'Year end' }],
		// The organization of an edit is in the query, and emptied notes are taken away.
		['an edited run', UpdatePayrollRunDTO, { ...details, notes: '' }],
		['a new line', CreatePayrollItemDTO, { organizationId, ...line }],
		['a new line by quantity', CreatePayrollItemDTO, { organizationId, ...line, quantity: 1.5, unitPrice: 67 }],
		['an edited line', UpdatePayrollItemDTO, { organizationId, ...line, description: '' }]
	])('takes %s as it is sent', async (_name, dto, body) => {
		expect(await received(dto, body)).toMatchObject(body);
	});

	it('takes neither a status nor totals from a body', async () => {
		const run = await received(UpdatePayrollRunDTO, { ...details, status: 'PAID', totalNet: 1 });
		expect(run).not.toHaveProperty('status');
		expect(run).not.toHaveProperty('totalNet');
	});
});
