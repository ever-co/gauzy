import { of, throwError } from 'rxjs';
import { PayrollFrequencyEnum, PayrollRunStatusEnum, PermissionsEnum } from '@gauzy/contracts';
import { payRun, refusal } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { inZone, WEST } from '../../testing/zone';
import { RunsListComponent } from './runs-list.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

describe('RunsListComponent', () => {
	const NO_FILTER = { status: null, frequency: null, periodStart: '', periodEnd: '' };
	const apiOf = (items = [payRun()], total = items.length) => ({
		runs: jest.fn((): unknown => of({ items, total })),
		statistics: jest.fn(() => of([]))
	});
	const view = [PermissionsEnum.ORG_PAYROLL_VIEW];

	it('lists the runs of the organization, with their amounts in their own currency', () => {
		const api = apiOf([payRun(), payRun({ id: 'run-2', currency: 'USD', status: PayrollRunStatusEnum.PAID })]);
		const { text, find } = renderPage(RunsListComponent, { permissions: view, api });
		expect(api.runs).toHaveBeenCalledWith('org-1', NO_FILTER, 1);
		expect(text('run-run-1')).toBe(
			'2026-12-01 – 2026-12-31 2026-12-30 PAYROLL.FREQUENCY.MONTHLY PAYROLL.STATUS.DRAFT €3,000.00 -€450.50 €2,549.50'
		);
		expect(text('run-run-2')).toContain('PAYROLL.STATUS.PAID $3,000.00 -$450.50 $2,549.50');
		expect(find('run-run-1')?.querySelector('a')?.getAttribute('href')).toBe('/pages/payroll/runs/run-1');
	});

	it('shows the days a run names, also west of UTC', () => {
		inZone(WEST, () => {
			const { text } = renderPage(RunsListComponent, { permissions: view, api: apiOf() });
			expect(text('run-run-1')).toContain('2026-12-01 – 2026-12-31 2026-12-30');
		});
	});

	it('offers a new run only to who may write one', () => {
		expect(renderPage(RunsListComponent, { permissions: view, api: apiOf() }).find('new-run')).toBeNull();
	});

	it('leads to the page of a new run', () => {
		const permissions = [...view, PermissionsEnum.ORG_PAYROLL_EDIT];
		const { find } = renderPage(RunsListComponent, { permissions, api: apiOf() });
		expect(find('new-run')?.getAttribute('href')).toBe('/pages/payroll/runs/new');
	});

	it('narrows the list from its first page on, and gives the whole list back', () => {
		const api = apiOf([payRun()], 60);
		const { fixture, page, type, click, text, find } = renderPage(RunsListComponent, { permissions: view, api });
		click('page-next');
		expect(api.runs).toHaveBeenLastCalledWith('org-1', NO_FILTER, 2);
		type('filter-from', '2026-01-01');
		type('filter-until', '2026-12-31');
		page.list.narrow({ status: PayrollRunStatusEnum.PAID });
		api.runs.mockReturnValue(of({ items: [], total: 0 }));
		page.list.narrow({ frequency: PayrollFrequencyEnum.WEEKLY });
		fixture.detectChanges();
		expect(api.runs).toHaveBeenLastCalledWith(
			'org-1',
			{ status: 'PAID', frequency: 'WEEKLY', periodStart: '2026-01-01', periodEnd: '2026-12-31' },
			1
		);
		expect(text('empty')).toContain('PAYROLL.FILTERS.NO_MATCH');

		click('clear-filters');
		expect(api.runs).toHaveBeenLastCalledWith('org-1', NO_FILTER, 1);
		expect(text('empty')).toBe('PAYROLL.RUNS.EMPTY');
		expect(find('clear-filters')).toBeNull();
	});

	it('shows every status and frequency as a filter', () => {
		const { page } = renderPage(RunsListComponent, { permissions: view, api: apiOf() });
		expect(page.statuses).toEqual(Object.values(PayrollRunStatusEnum));
		expect(page.frequencies).toEqual(Object.values(PayrollFrequencyEnum));
	});

	it('pages through the rows of a long list', () => {
		const { text, click, find } = renderPage(RunsListComponent, { permissions: view, api: apiOf([payRun()], 30) });
		expect(text('page-range')).toBe('PAYROLL.PAGER.RANGE');
		expect((find('page-previous') as HTMLButtonElement).disabled).toBe(true);
		click('page-next');
		expect((find('page-next') as HTMLButtonElement).disabled).toBe(true);
	});

	it('starts over for another organization', () => {
		const api = apiOf();
		const { page, store } = renderPage(RunsListComponent, { permissions: view, api });
		page.list.narrow({ status: PayrollRunStatusEnum.PAID });
		store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1' });
		expect(api.runs).toHaveBeenLastCalledWith('org-2', NO_FILTER, 1);
	});

	it('says why the list cannot be shown, and tries again', () => {
		const api = apiOf();
		api.runs.mockReturnValue(throwError(() => refusal(500)));
		const { find, click } = renderPage(RunsListComponent, { permissions: view, api });
		expect(find('load-error')).not.toBeNull();
		api.runs.mockReturnValue(of({ items: [payRun()], total: 1 }));
		click('retry');
		expect(find('run-run-1')).not.toBeNull();
	});
});
