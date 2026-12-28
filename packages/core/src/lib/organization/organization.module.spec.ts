/**
 * This import must stay FIRST, before any import that pulls a core service (see `user.email-lookup.spec.ts` for the
 * cycle it avoids).
 */
import '../core/entities/internal';

// The module graph reaches the Redis client, which nothing here connects
jest.mock('redis', () => ({ createClient: jest.fn() }));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { EventOutboxModule } from '../event-outbox/event-outbox.module';
import { OrganizationModule } from './organization.module';
import { TrackingSettingsChangeRecorder } from './tracking-settings-change';

const entriesOf = (kind: string): unknown[] => Reflect.getMetadata(kind, OrganizationModule) ?? [];

/**
 * The update handler records a change of the tracking settings through the event outbox. A module reads only the
 * providers of the modules it imports, so without the outbox module here the API and the worker would not start.
 */
describe('OrganizationModule — what the record of a tracking settings change needs', () => {
	it('provides the recorder and imports the outbox it writes to', () => {
		expect(entriesOf(MODULE_METADATA.PROVIDERS)).toContain(TrackingSettingsChangeRecorder);
		expect(entriesOf(MODULE_METADATA.IMPORTS)).toContain(EventOutboxModule);
	});

	it('leaves no import undefined, as an import caught in a cycle of files would be', () => {
		expect(entriesOf(MODULE_METADATA.IMPORTS)).not.toContain(undefined);
	});
});
