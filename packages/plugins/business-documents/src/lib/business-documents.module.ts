import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BUSINESS_DOCUMENTS_ENTITIES } from './entities';
import { DocumentHistoryReader } from './history/document-history.reader';
import { DocumentHistoryWriter } from './history/document-history.writer';
import { BusinessDocumentIndexService } from './index/business-document-index.service';
import { FiscalLabelService } from './numbering/fiscal-label';
import { BusinessDocumentTypeRegistry } from './registry/business-document-type.registry';

/**
 * The business document engine's Nest wiring. Every controller it registers carries
 * `@FeatureFlag(BusinessDocumentsFeatures.BUSINESS_DOCUMENTS)` with the `FeatureFlagGuard`, so a
 * tenant with the flag off gets 404 on every route.
 *
 * The type registry is exported for the installation's composition module, which binds the owners' port
 * tokens to it; a registered type changes nothing for a tenant with the flag off.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature([...BUSINESS_DOCUMENTS_ENTITIES]),
		MikroOrmModule.forFeature([...BUSINESS_DOCUMENTS_ENTITIES])
	],
	providers: [
		BusinessDocumentTypeRegistry,
		FiscalLabelService,
		BusinessDocumentIndexService,
		DocumentHistoryWriter,
		DocumentHistoryReader
	],
	exports: [BusinessDocumentTypeRegistry]
})
export class BusinessDocumentsModule {}
