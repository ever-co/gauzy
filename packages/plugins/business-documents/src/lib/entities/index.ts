import { BusinessDocument } from './business-document.entity';
import { BusinessDocumentBulkItem } from './business-document-bulk-item.entity';
import { BusinessDocumentChangeSet } from './business-document-change-set.entity';
import { BusinessDocumentLine } from './business-document-line.entity';
import { BusinessDocumentLineRollup } from './business-document-line-rollup.entity';
import { BusinessDocumentLink } from './business-document-link.entity';
import { BusinessDocumentNumber } from './business-document-number.entity';
import { BusinessDocumentRecurrence } from './business-document-recurrence.entity';
import { BusinessDocumentRecurrenceRun } from './business-document-recurrence-run.entity';
import { BusinessDocumentSeries } from './business-document-series.entity';
import { BusinessDocumentTolerance } from './business-document-tolerance.entity';
import { BusinessDocumentTotals } from './business-document-totals.entity';

export { BusinessDocument } from './business-document.entity';
export { BusinessDocumentBulkItem } from './business-document-bulk-item.entity';
export { BusinessDocumentChangeSet } from './business-document-change-set.entity';
export { BusinessDocumentLine } from './business-document-line.entity';
export { BusinessDocumentLineRollup } from './business-document-line-rollup.entity';
export { BusinessDocumentLink } from './business-document-link.entity';
export { BusinessDocumentNumber } from './business-document-number.entity';
export { BusinessDocumentRecurrence } from './business-document-recurrence.entity';
export { BusinessDocumentRecurrenceRun } from './business-document-recurrence-run.entity';
export { BusinessDocumentSeries } from './business-document-series.entity';
export { BusinessDocumentTolerance } from './business-document-tolerance.entity';
export { BusinessDocumentTotals } from './business-document-totals.entity';
export { NIL_ID } from './nil-id';

/** Every entity of the engine, for both ORMs; each one's table is created by the plugin's migrations. */
export const BUSINESS_DOCUMENTS_ENTITIES = [
	BusinessDocument,
	BusinessDocumentLine,
	BusinessDocumentLineRollup,
	BusinessDocumentLink,
	BusinessDocumentSeries,
	BusinessDocumentNumber,
	BusinessDocumentTolerance,
	BusinessDocumentChangeSet,
	BusinessDocumentTotals,
	BusinessDocumentRecurrence,
	BusinessDocumentRecurrenceRun,
	BusinessDocumentBulkItem
];
