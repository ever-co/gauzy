import { of, throwError } from 'rxjs';
import { IPayrollStatistics } from '@gauzy/contracts';
import { refusal } from '../../testing/fixtures';
import { renderPage } from '../../testing/page';
import { RegisterStatisticsCardComponent } from './register-statistics-card.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('RegisterStatisticsCardComponent', () => {
	const euros: IPayrollStatistics = {
		currency: 'EUR',
		totalRuns: 3,
		totalEmployeesPaid: 12,
		totalGrossPaid: 48210.4,
		totalDeductions: 12100.1,
		totalNetPaid: 36110.3
	};
	const dollars: IPayrollStatistics = {
		currency: 'USD',
		totalRuns: 1,
		totalEmployeesPaid: 2,
		totalGrossPaid: 9000,
		totalDeductions: 0,
		totalNetPaid: 9000
	};
	const render = (statistics: jest.Mock) => renderPage(RegisterStatisticsCardComponent, { api: { statistics } });

	it('shows the figures of the response, a card per currency and nothing added up', () => {
		const statistics = jest.fn(() => of([euros, dollars]));
		const { fixture, named } = render(statistics);
		expect(statistics).toHaveBeenCalledWith('org-1');
		expect(named('statistics-')).toEqual(['statistics-EUR', 'statistics-USD']);
		const figures = [...(fixture.nativeElement as HTMLElement).querySelectorAll('nb-card')].map((card) =>
			['gross', 'deductions', 'net', 'run-count', 'employee-count'].map((name) =>
				card.querySelector(`[data-test="${name}"]`)?.textContent?.trim()
			)
		);
		expect(figures).toEqual([
			['€48,210.40', '-€12,100.10', '€36,110.30', '3', '12'],
			['$9,000.00', '$0.00', '$9,000.00', '1', '2']
		]);
	});

	it('takes no room before the first run is paid', () => {
		const { fixture } = render(jest.fn(() => of([])));
		expect((fixture.nativeElement as HTMLElement).textContent?.trim()).toBe('');
	});

	it('says so when the figures cannot be read, and reads them for the next organization', () => {
		const statistics = jest.fn((): unknown => throwError(() => refusal(500)));
		const { fixture, find, named, store } = render(statistics);
		expect(find('statistics-error')).not.toBeNull();
		statistics.mockReturnValue(of([dollars]));
		store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1' });
		fixture.detectChanges();
		expect(statistics).toHaveBeenLastCalledWith('org-2');
		expect(named('statistics-')).toEqual(['statistics-USD']);
	});
});
