// The module graph reaches the Redis client, which nothing here connects.
jest.mock('redis', () => ({ createClient: jest.fn() }));

// Must stay first: loads the entity graph before any handler pulls an entity (see activity.controller.spec.ts).
import '../../core/entities/internal';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureService } from '../../feature/feature.service';
import { MikroOrmOrganizationRepository } from '../../organization/repository/mikro-orm-organization.repository';
import { TypeOrmOrganizationRepository } from '../../organization/repository/type-orm-organization.repository';
import { ActivityModule } from '../activity/activity.module';
import { BulkActivitiesSaveHandler } from '../activity/commands/handlers/bulk-activities-save.handler';
import { TimerModule } from '../timer/timer.module';
import { TimerService } from '../timer/timer.service';
import { ActivityMeasurement } from './activity-measurement';
import { CreateTimeSlotHandler } from './commands/handlers/create-time-slot.handler';
import { TimeSlotBulkCreateHandler } from './commands/handlers/time-slot-bulk-create.handler';
import { TimeSlotBulkCreateOrUpdateHandler } from './commands/handlers/time-slot-bulk-create-or-update.handler';
import { TimeSlotCreateHandler } from './commands/handlers/time-slot-create.handler';
import { UpdateTimeSlotHandler } from './commands/handlers/update-time-slot.handler';
import { TimeSlotModule } from './time-slot.module';

/**
 * The rule reaches the handlers through the injector: the module that declares them must provide it, and what it asks
 * for in turn, or the API does not start.
 */
describe('TimeSlotModule and the activity measurement rule', () => {
	const declaredBy = (module: unknown, key: string): any[] => Reflect.getMetadata(key, module as object) ?? [];
	const providers = declaredBy(TimeSlotModule, MODULE_METADATA.PROVIDERS);
	const askedBy = (target: unknown): unknown[] => Reflect.getMetadata('design:paramtypes', target as object) ?? [];

	it.each([
		CreateTimeSlotHandler,
		TimeSlotCreateHandler,
		UpdateTimeSlotHandler,
		TimeSlotBulkCreateHandler,
		TimeSlotBulkCreateOrUpdateHandler
	])('hands it to %p', (handler) => {
		expect(providers).toContain(handler);
		expect(askedBy(handler)).toContain(ActivityMeasurement);
		expect(providers).toContain(ActivityMeasurement);
	});

	it.each([
		['the activities sent with a slot', ActivityModule, BulkActivitiesSaveHandler],
		['the slots a moved timer start makes', TimerModule, TimerService]
	])('reaches %s, in another module', (_writes, module, writer) => {
		expect(declaredBy(module, MODULE_METADATA.PROVIDERS)).toContain(writer);
		expect(askedBy(writer)).toContain(ActivityMeasurement);
		const imported = declaredBy(module, MODULE_METADATA.IMPORTS).map((entry) => entry?.forwardRef?.() ?? entry);
		expect(imported).toContain(TimeSlotModule);
		expect(declaredBy(TimeSlotModule, MODULE_METADATA.EXPORTS)).toContain(ActivityMeasurement);
	});

	it('provides the organizations it reads; the feature service comes from its own global module', () => {
		expect(askedBy(ActivityMeasurement)).toEqual([
			TypeOrmOrganizationRepository,
			MikroOrmOrganizationRepository,
			FeatureService
		]);
		expect(providers).toEqual(
			expect.arrayContaining([TypeOrmOrganizationRepository, MikroOrmOrganizationRepository])
		);
	});
});
