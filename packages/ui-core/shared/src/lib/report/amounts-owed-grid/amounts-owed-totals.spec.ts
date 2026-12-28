import { IEmployee } from '@gauzy/contracts';
import { sumAmountsOwed } from './amounts-owed-grid.component';

describe('sumAmountsOwed', () => {
	const employee = (billRateCurrency: string) => ({ billRateCurrency }) as IEmployee;

	it('adds hours across all rows and amounts per currency', () => {
		const total = sumAmountsOwed([
			{ employee: employee('USD'), duration: 3600, amount: 10, currency: 'USD' },
			{ employee: employee('USD'), duration: 1800, amount: 5.5, currency: 'USD' },
			{ employee: employee('USD'), duration: 900, amount: 20, currency: 'EUR' }
		]);
		expect(total.duration).toBe(6300);
		expect(total.amounts).toEqual([
			{ currency: 'USD', amount: 15.5 },
			{ currency: 'EUR', amount: 20 }
		]);
	});

	it("falls back to the employee's billing currency when the row has none", () => {
		const total = sumAmountsOwed([{ employee: employee('GBP'), duration: 60, amount: 1 }]);
		expect(total.amounts).toEqual([{ currency: 'GBP', amount: 1 }]);
	});

	it('is zero for no rows', () => {
		expect(sumAmountsOwed([])).toEqual({ duration: 0, amounts: [] });
		expect(sumAmountsOwed(undefined)).toEqual({ duration: 0, amounts: [] });
	});
});
