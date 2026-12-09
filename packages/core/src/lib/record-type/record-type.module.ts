import { Global, Module } from '@nestjs/common';
import { RecordTypeRegistry } from './record-type.registry';

/**
 * Exposes the record type registry.
 *
 * Global because the features that read it (custom fields, saved views, links, reports, imports) sit in many
 * packages, and each one would otherwise import this module for a list that is the same everywhere.
 */
@Global()
@Module({
	providers: [RecordTypeRegistry],
	exports: [RecordTypeRegistry]
})
export class RecordTypeModule {}
