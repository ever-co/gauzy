import { Module } from '@nestjs/common';

/**
 * The report builder's module. It registers no route and no provider yet: with the plugin loaded and the feature
 * off, nothing a tenant reaches changes.
 */
@Module({})
export class ReportBuilderModule {}
