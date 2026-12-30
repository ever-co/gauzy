import { Logger } from '@nestjs/common';
import { InboxDeliveryLanes } from './inbox-delivery-lanes';

const MINUTE = 60 * 1000;

describe('InboxDeliveryLanes: a delivery that takes longer than its row was put off for', () => {
	beforeEach(() => {
		jest.useFakeTimers();
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it('is kept from the other sweeps until it ends, and no longer', async () => {
		let end: () => void = () => undefined;
		const sending = new Promise<void>((resolve) => (end = resolve));
		const putOff = jest.fn(async (_job: string, _from?: Date) => undefined);
		const run = new InboxDeliveryLanes().run(['mail'], () => 'tenant-1', () => sending, putOff);
		await jest.advanceTimersByTimeAsync(MINUTE);
		await run;
		expect(putOff).toHaveBeenCalledTimes(1);

		await jest.advanceTimersByTimeAsync(40 * MINUTE);
		const renewed = putOff.mock.calls.length;
		const lastFrom = putOff.mock.calls[renewed - 1][1] as Date;
		expect(Date.now() - lastFrom.getTime()).toBeLessThanOrEqual(5 * MINUTE);

		end();
		await jest.advanceTimersByTimeAsync(40 * MINUTE);
		expect(putOff).toHaveBeenCalledTimes(renewed);
	});
});
