import { Module } from '@nestjs/common';
import { ERROR_OCCURRENCE_SINK } from '@gauzy/core';
import { AdminConsoleUsage } from '../schedule/admin-console-usage';
import { AdminErrorFlush } from './admin-error-flush';
import { AdminErrorsDataModule } from './admin-errors-data.module';
import { ErrorOccurrenceSink } from './error-occurrence.sink';

/**
 * The error log's capture in a process: the sink, bound to `ERROR_OCCURRENCE_SINK` for the global filters the API
 * registers at boot, and the flush that writes what it takes. A process that does not import it binds no sink: its
 * filters answer exactly as before and report nothing.
 */
@Module({
	imports: [AdminErrorsDataModule],
	providers: [
		ErrorOccurrenceSink,
		{ provide: ERROR_OCCURRENCE_SINK, useExisting: ErrorOccurrenceSink },
		AdminConsoleUsage,
		AdminErrorFlush
	],
	exports: [ErrorOccurrenceSink, ERROR_OCCURRENCE_SINK]
})
export class AdminErrorCaptureModule {}
