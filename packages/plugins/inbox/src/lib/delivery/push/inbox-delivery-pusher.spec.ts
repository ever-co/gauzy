/** One device never holds up the others: the delivery sweep sends every person's pushes one after the other. */
jest.mock('web-push', () => ({ sendNotification: jest.fn() }));
jest.mock('@gauzy/core', () => ({
	pinnedWebhookLookup: jest.fn(),
	refusalForResolvedEndpoint: jest.fn(async () => null),
	WebhookEndpointRefusedError: class extends Error {}
}));
jest.mock('./inbox-push.constants', () => ({
	...jest.requireActual('./inbox-push.constants'),
	readInboxWebPushConfig: () => ({ publicKey: 'public', privateKey: 'private', subject: 'mailto:a@example.com' })
}));

import { Agent } from 'node:https';
import * as webPush from 'web-push';
import { InboxDeliveryPusher, InboxPushGoneError } from './inbox-delivery-pusher';
import { INBOX_PUSH_DEADLINE_MS } from './inbox-push.constants';

const DEVICE = { endpoint: 'https://push.example.com/send/1', p256dh: 'p', auth: 'a' };
const PAYLOAD = { title: 't', body: 'b', kindLabel: 'k', url: 'u', itemId: 'i', tag: 'g' };

describe('InboxDeliveryPusher.send', () => {
	const sendNotification = webPush.sendNotification as unknown as jest.Mock;

	beforeEach(() => {
		jest.useFakeTimers();
		sendNotification.mockReset();
	});

	afterEach(() => jest.useRealTimers());

	it('gives up on a push service that never answers, and closes the connection', async () => {
		const close = jest.spyOn(Agent.prototype, 'destroy');
		sendNotification.mockReturnValue(new Promise(() => undefined));

		const outcome = expect(new InboxDeliveryPusher().send(DEVICE, PAYLOAD)).rejects.toThrow('did not answer in time');
		await jest.advanceTimersByTimeAsync(INBOX_PUSH_DEADLINE_MS);

		await outcome;
		expect(close).toHaveBeenCalledTimes(1);
		close.mockRestore();
	});

	it('leaves no timer behind once the push service answered', async () => {
		sendNotification.mockResolvedValue({ statusCode: 201 });
		await expect(new InboxDeliveryPusher().send(DEVICE, PAYLOAD)).resolves.toBeUndefined();
		expect(jest.getTimerCount()).toBe(0);
	});

	it('still says that a device is gone', async () => {
		sendNotification.mockRejectedValue({ statusCode: 410 });
		await expect(new InboxDeliveryPusher().send(DEVICE, PAYLOAD)).rejects.toBeInstanceOf(InboxPushGoneError);
	});
});
