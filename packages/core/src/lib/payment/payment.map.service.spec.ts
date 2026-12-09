import { IPayment } from '@gauzy/contracts';
import { PaymentMapService } from './payment.map.service';

const row = (overrides: Record<string, unknown>): IPayment =>
	({
		organizationContactId: 'client-1',
		projectId: 'project-1',
		paymentDate: '2026-11-07',
		duration: '0',
		...overrides
	}) as unknown as IPayment;

/** The percentages of the rows `mapByDate` answers for one day, one client and one project. */
const percentagesOf = (payments: IPayment[]): unknown[] => {
	// The runtime shape (clients, with a list of rows per project) differs from the declared report type, so read it through a local type.
	type Day = { clients: { projects: { payments: { duration_percentage?: unknown }[] }[] }[] };
	const [day] = new PaymentMapService().mapByDate(payments) as unknown as Day[];
	return day.clients[0].projects[0].payments.map((payment) => payment.duration_percentage);
};

describe('PaymentMapService duration percentage', () => {
	it('shares the day between its payments', () => {
		const percentages = percentagesOf([row({ duration: '300' }), row({ duration: '100' })]);

		expect(percentages).toEqual([75, 25]);
	});

	it('keeps a zero-duration payment of a busy day at 0', () => {
		const percentages = percentagesOf([row({ duration: '200' }), row({ duration: '0' })]);

		expect(percentages).toEqual([100, 0]);
	});

	it('reports 0, not NaN, when the durations of the day add up to 0', () => {
		const percentages = percentagesOf([row({ duration: '0' }), row({ duration: '0' })]);

		expect(percentages).toEqual([0, 0]);
	});

	it('reports 0 for a duration that is not a number, and keeps the real share of the other rows', () => {
		const percentages = percentagesOf([row({ duration: '120' }), row({ duration: null })]);

		expect(percentages).toEqual([100, 0]);
	});
});
