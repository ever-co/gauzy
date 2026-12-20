import { Injectable, OnModuleInit, Optional } from '@nestjs/common';
import { declareStreamedEvents, GraphqlSubscriptionConsumer, SubscriptionCatalogue } from '@gauzy/core';
import { HubstaffSyncEvent } from './hubstaff-sync.events';

/**
 * The facts a Hubstaff sync run appends to the outbox: a run's end, and a connection whose authorization expired.
 * They fire once per run at most, and carry ids, days and counts only.
 */
export const HUBSTAFF_STREAMED_EVENTS: readonly string[] = Object.values(HubstaffSyncEvent);

/**
 * Declares {@link HUBSTAFF_STREAMED_EVENTS} with the subscription catalogue when the module starts.
 *
 * The webhook and subscription consumers of the outbox are dispatched exactly the names the catalogue holds: until
 * they are declared, the facts are appended and reach no webhook, not even one that subscribes to every event.
 */
@Injectable()
export class HubstaffSyncStreamedEvents implements OnModuleInit {
	/**
	 * @param catalogue The events this installation streams.
	 * @param consumer The outbox consumer that feeds subscribers; absent where nothing serves them.
	 */
	constructor(
		private readonly catalogue: SubscriptionCatalogue,
		@Optional() private readonly consumer?: GraphqlSubscriptionConsumer
	) {}

	/** Declares the names, and has the outbox consumer listen for them. */
	onModuleInit(): void {
		declareStreamedEvents(this.catalogue, this.consumer, ...HUBSTAFF_STREAMED_EVENTS);
	}
}
