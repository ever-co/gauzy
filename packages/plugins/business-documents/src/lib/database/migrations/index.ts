/**
 * The migration classes of this plugin, one file each, named `<timestamp>-<Name>.ts`. Their timestamps are
 * `1791000070100` to `1791000070199`; `../business-documents-migrations.ts` lists them in run order.
 */
export { CreateBusinessDocumentIndexTables1791000070100 } from './1791000070100-CreateBusinessDocumentIndexTables';
export { CreateBusinessDocumentNumberingTables1791000070110 } from './1791000070110-CreateBusinessDocumentNumberingTables';
export { CreateBusinessDocumentControlTables1791000070120 } from './1791000070120-CreateBusinessDocumentControlTables';
export { CreateBusinessDocumentAutomationTables1791000070130 } from './1791000070130-CreateBusinessDocumentAutomationTables';
export {
	BUSINESS_DOCUMENTS_FEATURE_ROW,
	SeedBusinessDocumentsFeature1791000070190
} from './1791000070190-SeedBusinessDocumentsFeature';
export { SeedBusinessDocumentsRolePermissions1791000070195 } from './1791000070195-SeedBusinessDocumentsRolePermissions';
