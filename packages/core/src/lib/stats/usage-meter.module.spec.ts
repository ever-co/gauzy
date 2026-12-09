// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../core/entities/internal';

import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { USAGE_METER } from '@gauzy/contracts';
import { StatsModule } from './stats.module';
import { UsageMeterModule } from './usage-meter.module';
import { UsageMeterService } from './usage-meter.service';

/**
 * The usage meter is bound to `USAGE_METER` in a global module that `StatsModule` imports, so a plugin reaches the
 * token without importing `StatsModule`.
 */
describe('UsageMeterModule', () => {
	it('binds USAGE_METER to the usage meter and exports it everywhere', () => {
		const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, UsageMeterModule);
		const exported = Reflect.getMetadata(MODULE_METADATA.EXPORTS, UsageMeterModule);

		expect(providers).toContainEqual({ provide: USAGE_METER, useExisting: UsageMeterService });
		expect(exported).toEqual(expect.arrayContaining([USAGE_METER, UsageMeterService]));
		expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, UsageMeterModule)).toBe(true);
	});

	it('is registered by StatsModule', () => {
		const imports: Array<{ forwardRef?: () => unknown }> = Reflect.getMetadata(
			MODULE_METADATA.IMPORTS,
			StatsModule
		);
		const forwarded = imports.map((entry) => entry.forwardRef?.());

		expect(forwarded).toContain(UsageMeterModule);
	});
});
