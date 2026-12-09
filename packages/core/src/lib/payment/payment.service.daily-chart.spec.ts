/**
 * Load the entity graph FIRST, as the application does: the service reaches the email service, whose
 * import through the validators otherwise leaves an entity decorator undefined.
 */
import '../core/entities/internal';

import { IGetPaymentInput } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { MultiORMEnum } from '../core/utils';
import { RecordingQueryBuilder } from '../time-tracking/testing/recording-query-builder';
import { PaymentService } from './payment.service';

/**
 * `GET /payments/report/daily-chart` answers one total per day for the payments report's chart. Each day's total was
 * written with `toFixed(1)`, so the cents of every day were rounded away: 12.34 read as "12.3" and 0.04 as "0.0",
 * a day with payments charted as a day with none. A day's total is now written to the cent.
 */

const TENANT_ID = '11550000-0000-4000-8000-0000000000aa';

const REQUEST = {
	organizationId: '11550000-0000-4000-8000-0000000000bb',
	startDate: '2026-10-01',
	endDate: '2026-10-03',
	timeZone: 'UTC'
} as unknown as IGetPaymentInput;

/** A payment on 2 October, UTC. */
const paymentOf = (amount: string | number) => ({ amount, paymentDate: new Date('2026-10-02T12:00:00.000Z') });

async function chartOf(amounts: Array<string | number>) {
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_ID);

	const builder = new RecordingQueryBuilder('payment');
	builder.rows = amounts.map(paymentOf);
	// `tableName` is read from the repository's metadata and names the query builder's alias.
	const typeOrmRepository = { metadata: { tableName: 'payment' }, createQueryBuilder: jest.fn(() => builder) };
	const service = new PaymentService(typeOrmRepository as any, {} as any, {} as any);
	Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });

	const chart = await service.getDailyReportCharts(REQUEST);
	return chart.find((day) => day.date === '2026-10-02');
}

describe('PaymentService.getDailyReportCharts — a day’s total is written to the cent', () => {
	afterEach(() => jest.restoreAllMocks());

	it('keeps the cents of a day’s total', async () => {
		expect(await chartOf(['12.34'])).toEqual({ date: '2026-10-02', value: { payment: '12.34' } });
	});

	it('keeps a total below ten cents, which one decimal place wrote as zero', async () => {
		expect(await chartOf(['0.04'])).toEqual({ date: '2026-10-02', value: { payment: '0.04' } });
	});

	it('sums the payments of the day before it writes the total', async () => {
		expect(await chartOf(['10.10', 20.2, '0.05'])).toEqual({ date: '2026-10-02', value: { payment: '30.35' } });
	});

	it('still writes a whole total as a number with a decimal part, which the chart reads as the same value', async () => {
		const day = await chartOf(['100']);
		expect(day?.value.payment).toBe('100.00');
		expect(Number(day?.value.payment)).toBe(100);
	});

	it('still answers 0 for a day with no payment', async () => {
		expect(await chartOf([])).toEqual({ date: '2026-10-02', value: { payment: 0 } });
	});
});
