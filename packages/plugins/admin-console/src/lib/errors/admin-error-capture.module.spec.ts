/**
 * The error log's capture binds the sink the global filters resolve at boot to the one instance the flush writes from
 * and the worker's half hands failures to.
 *
 * `@gauzy/core` is the kernel's CRUD base and the few parts the services and the scrubber use: its barrel boots the
 * whole application graph.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/job-services-core').jobServicesCore(),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/database-error'),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/error-occurrence-sink')
}));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { ERROR_OCCURRENCE_SINK } from '@gauzy/core';
import { AdminErrorCaptureModule } from './admin-error-capture.module';
import { AdminErrorsDataModule } from './admin-errors-data.module';
import { ErrorOccurrenceSink } from './error-occurrence.sink';

describe('AdminErrorCaptureModule', () => {
	it('binds the error sink token to the sink, and exports both', () => {
		const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AdminErrorCaptureModule);

		expect(providers).toContainEqual({ provide: ERROR_OCCURRENCE_SINK, useExisting: ErrorOccurrenceSink });
		expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminErrorCaptureModule)).toEqual([AdminErrorsDataModule]);
		expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, AdminErrorCaptureModule)).toEqual([
			ErrorOccurrenceSink,
			ERROR_OCCURRENCE_SINK
		]);
	});
});
