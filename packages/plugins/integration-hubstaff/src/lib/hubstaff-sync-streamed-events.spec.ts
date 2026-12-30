import { SubscriptionCatalogue } from '@gauzy/core';
import { HubstaffSyncEvent } from './hubstaff-sync.events';
import { HUBSTAFF_STREAMED_EVENTS, HubstaffSyncStreamedEvents } from './hubstaff-sync-streamed-events';

describe('HubstaffSyncStreamedEvents', () => {
	it('declares every fact a run appends, so webhooks and subscribers are dispatched them', () => {
		const catalogue = new SubscriptionCatalogue();
		const consumer = { register: jest.fn() };

		new HubstaffSyncStreamedEvents(catalogue, consumer as never).onModuleInit();

		expect([...HUBSTAFF_STREAMED_EVENTS].sort()).toEqual(Object.values(HubstaffSyncEvent).sort());
		for (const name of Object.values(HubstaffSyncEvent)) {
			expect(catalogue.has(name)).toBe(true);
		}
		// The consumer registers again, now that it has names to listen for
		expect(consumer.register).toHaveBeenCalledTimes(1);
	});

	it('declares them where nothing serves subscribers too', () => {
		const catalogue = new SubscriptionCatalogue();

		new HubstaffSyncStreamedEvents(catalogue).onModuleInit();

		expect(catalogue.names()).toEqual(expect.arrayContaining([HubstaffSyncEvent.RUN_FAILED]));
	});
});
