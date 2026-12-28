import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { BUSINESS_DOCUMENTS_MIGRATIONS } from './database/business-documents-migrations';
import { BusinessDocumentsModule } from './business-documents.module';
import { BUSINESS_DOCUMENTS_FEATURES } from './business-documents.features';
import { BUSINESS_DOCUMENTS_PERMISSIONS } from './business-documents.permissions';
import { BUSINESS_DOCUMENTS_SETTINGS } from './business-documents.settings';
import { BUSINESS_DOCUMENTS_ENTITIES } from './entities';

/**
 * Business documents: one numbering, lifecycle, link and history engine for every document type a
 * feature registers.
 *
 * Owning plugins keep their documents in their own tables and never import this one: each binds its
 * own port token to the engine in the installation's composition module. Every installation loads
 * the plugin, and nothing changes for a tenant until `FEATURE_BUSINESS_DOCUMENTS` is switched on.
 */
@Plugin({
	imports: [BusinessDocumentsModule],
	entities: [...BUSINESS_DOCUMENTS_ENTITIES],
	migrations: [...BUSINESS_DOCUMENTS_MIGRATIONS],
	permissions: [...BUSINESS_DOCUMENTS_PERMISSIONS],
	features: [...BUSINESS_DOCUMENTS_FEATURES],
	settings: [...BUSINESS_DOCUMENTS_SETTINGS]
})
export class BusinessDocumentsPlugin {}
