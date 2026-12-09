import { inspect } from 'node:util';
import { explained } from './error-utils';

/**
 * The tools wrap each API call in `explained`: a refusal reaches the assistant as what was being done and the reason
 * the API gave, and the error thrown keeps nothing of the HTTP client's error, whose request headers hold the
 * caller's token.
 */

/** An error as the HTTP client throws it for a refused request: its own message, the API's answer, its request. */
const refused = (status: number, message: string) =>
	Object.assign(new Error(`Request failed with status code ${status}`), {
		response: { status, data: { message } },
		config: { headers: { Authorization: 'Bearer token-of-marie' } }
	});

describe('error-utils: an explained API call', () => {
	it('answers what the call answers', async () => {
		await expect(explained('Could not read the price list', async () => ({ id: 'acme' }))).resolves.toEqual({
			id: 'acme'
		});
	});

	it("names what was being done and the API's reason", async () => {
		const call = () => Promise.reject(refused(404, 'GIFT_CARD_NOT_FOUND'));

		await expect(explained('Could not read the gift card balance', call)).rejects.toThrow(
			'Could not read the gift card balance: Request failed with status code 404: GIFT_CARD_NOT_FOUND'
		);
	});

	it('keeps the HTTP error, and the token in its request headers, out of the error it throws', async () => {
		const thrown: unknown = await explained('Could not validate the coupon', () =>
			Promise.reject(refused(403, 'Forbidden resource'))
		).catch((error: unknown) => error);

		expect(thrown).toBeInstanceOf(Error);
		expect((thrown as { cause?: unknown }).cause).toBeUndefined();
		// Nothing but its message and stack: an HTTP error kept under any name would carry its request with it
		expect(Object.getOwnPropertyNames(thrown).sort()).toEqual(['message', 'stack']);
		// And nothing anywhere inside it, read the way a logger reads an error, to any depth
		expect(inspect(thrown, { showHidden: true, depth: null })).not.toContain('token-of-marie');
	});
});
