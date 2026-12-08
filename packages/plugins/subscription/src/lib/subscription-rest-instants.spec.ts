/**
 * The instants the subscription routes take in a JSON body, read through the pipe those routes state.
 *
 * A JSON body carries an instant as RFC 3339 text or a millisecond count, never as a `Date`, and `@IsDate()` alone
 * refuses both ("must be a Date instance"). Each member below is read as a `Date` before it is validated, as the
 * billing run's `asOf` always was; a `Date`, a missing member and null keep reaching the handler as they did.
 *
 * `@gauzy/core` boots the whole application graph from its barrel; the DTOs read only the money layer from it.
 */
jest.mock('@gauzy/core', () => ({
	Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money
}));

import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { PauseSubscriptionDTO } from './subscription/dto/subscription-action.dto';

const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');

/** November 26 in each form a JSON body carries it. */
const SENT_FORMS: [string, string | number][] = [
	['RFC 3339 text', NOVEMBER_26.toISOString()],
	['a millisecond count', NOVEMBER_26.getTime()]
];

/** The pipe every one of these routes states: `@UseValidationPipe({ transform: true, whitelist: true })`. */
const ROUTE_PIPE = new ValidationPipe({ transform: true, whitelist: true });

/**
 * @param metatype The DTO the route declares for its body.
 * @param body The body a caller sent.
 * @returns The body as the route's pipe hands it to the handler.
 * @throws BadRequestException when the pipe refuses the body.
 */
async function readByRoutePipe<T>(metatype: new () => T, body: Record<string, unknown>): Promise<T> {
	return await ROUTE_PIPE.transform(body, { type: 'body', metatype, data: '' });
}

describe('POST /subscriptions/:id/pause', () => {
	it.each(SENT_FORMS)('reads an until sent as %s as that instant', async (_form, sent) => {
		const read = await readByRoutePipe(PauseSubscriptionDTO, { until: sent, reason: 'Marie is away.' });

		expect(read.until).toEqual(NOVEMBER_26);
		expect(read.reason).toBe('Marie is away.');
	});

	it('takes a Date, null or no until as it did', async () => {
		await expect(readByRoutePipe(PauseSubscriptionDTO, { until: NOVEMBER_26 })).resolves.toEqual({
			until: NOVEMBER_26
		});
		await expect(readByRoutePipe(PauseSubscriptionDTO, { until: null })).resolves.toEqual({ until: null });
		await expect(readByRoutePipe(PauseSubscriptionDTO, { reason: 'Marie is away.' })).resolves.toEqual({
			reason: 'Marie is away.'
		});
	});

	it('still refuses text that names no instant', async () => {
		await expect(readByRoutePipe(PauseSubscriptionDTO, { until: 'next week' })).rejects.toThrow(
			BadRequestException
		);
	});
});
