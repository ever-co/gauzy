import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import {
	PayrollFrequencyEnum,
	PayrollItemCategoryEnum,
	PayrollItemTypeEnum,
	PayrollRunStatusEnum
} from '@gauzy/contracts';
import { PayrollRunApiService } from './payroll-run-api.service';

describe('PayrollRunApiService', () => {
	let api: PayrollRunApiService;
	let http: HttpTestingController;

	beforeEach(() => {
		api = TestBed.inject(PayrollRunApiService);
		http = TestBed.inject(HttpTestingController);
	});
	afterEach(() => http.verify());

	const sent = (method: string, path: string) =>
		http.expectOne((request) => request.method === method && request.url.endsWith(path)).request;

	it('asks for one page of the organization, and leaves an empty filter out', () => {
		const status = PayrollRunStatusEnum.DRAFT;
		api.runs('org-1', { status, frequency: null, periodStart: '2026-12-01', periodEnd: '' }, 2).subscribe();
		expect(Object.fromEntries(new URLSearchParams(sent('GET', '/payroll-run').params.toString()))).toEqual({
			organizationId: 'org-1',
			status: 'DRAFT',
			periodStart: '2026-12-01',
			page: '2',
			limit: '25'
		});
	});

	it('names the organization on every read of a run', () => {
		api.run('org-1', 'run-1').subscribe();
		expect(sent('GET', '/payroll-run/run-1').params.get('organizationId')).toBe('org-1');
		api.summary('org-1', 'run-1').subscribe();
		expect(sent('GET', '/payroll-run/run-1/summary').params.get('organizationId')).toBe('org-1');
		api.statistics('org-1').subscribe();
		expect(sent('GET', '/payroll-run/statistics').params.get('organizationId')).toBe('org-1');
	});

	const details = {
		periodStart: '2026-12-01',
		periodEnd: '2026-12-31',
		payDate: '2026-12-30',
		frequency: PayrollFrequencyEnum.MONTHLY,
		currency: 'EUR'
	};

	it('creates a run without the notes nobody wrote, and can take the notes of a run away', () => {
		api.createRun('org-1', { ...details, notes: '' }).subscribe();
		expect(sent('POST', '/payroll-run').body).toEqual({ organizationId: 'org-1', ...details });
		api.updateRun('org-1', 'run-1', { ...details, notes: '' }).subscribe();
		const update = sent('PUT', '/payroll-run/run-1');
		expect(update.body).toEqual({ ...details, notes: '' });
		expect(update.params.get('organizationId')).toBe('org-1');
	});

	it.each(['submit', 'approve', 'process', 'cancel'] as const)('takes the step %s', (step) => {
		api.stepRun('org-1', 'run-1', step).subscribe();
		expect(sent('PUT', `/payroll-run/run-1/${step}`).params.get('organizationId')).toBe('org-1');
	});

	it('adds, changes and removes a line', () => {
		const line = {
			employeeId: 'employee-ada',
			type: PayrollItemTypeEnum.BONUS,
			category: PayrollItemCategoryEnum.EARNING,
			amount: 100
		};
		api.addLine('org-1', 'run-1', line).subscribe();
		expect(sent('POST', '/payroll-run/run-1/items').body).toEqual({ organizationId: 'org-1', ...line });
		api.updateLine('org-1', 'run-1', 'line-1', { amount: 120 }).subscribe();
		expect(sent('PUT', '/payroll-run/run-1/items/line-1').body).toEqual({ organizationId: 'org-1', amount: 120 });
		api.removeLine('org-1', 'run-1', 'line-1').subscribe();
		expect(sent('DELETE', '/payroll-run/run-1/items/line-1').params.get('organizationId')).toBe('org-1');
	});
});
