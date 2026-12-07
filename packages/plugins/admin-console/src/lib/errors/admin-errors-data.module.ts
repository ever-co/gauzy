import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { AdminErrorGroup } from './admin-error-group.entity';
import { AdminErrorGroupService } from './admin-error-group.service';
import { AdminErrorLogWriter } from './admin-error-log.writer';
import { AdminErrorOccurrence } from './admin-error-occurrence.entity';
import { AdminErrorOccurrenceService } from './admin-error-occurrence.service';
import { MikroOrmAdminErrorGroupRepository } from './repository/mikro-orm-admin-error-group.repository';
import { MikroOrmAdminErrorOccurrenceRepository } from './repository/mikro-orm-admin-error-occurrence.repository';
import { TypeOrmAdminErrorGroupRepository } from './repository/type-orm-admin-error-group.repository';
import { TypeOrmAdminErrorOccurrenceRepository } from './repository/type-orm-admin-error-occurrence.repository';

/** The tables of the error log, in both ORMs. */
export const ADMIN_ERROR_ENTITIES = [AdminErrorGroup, AdminErrorOccurrence];

/** The error log's data: the group and occurrence tables, their services and the writer, for the API and the worker. */
@Module({
	imports: [TypeOrmModule.forFeature(ADMIN_ERROR_ENTITIES), MikroOrmModule.forFeature(ADMIN_ERROR_ENTITIES)],
	providers: [
		TypeOrmAdminErrorGroupRepository,
		MikroOrmAdminErrorGroupRepository,
		TypeOrmAdminErrorOccurrenceRepository,
		MikroOrmAdminErrorOccurrenceRepository,
		AdminErrorGroupService,
		AdminErrorOccurrenceService,
		AdminErrorLogWriter
	],
	exports: [AdminErrorGroupService, AdminErrorOccurrenceService, AdminErrorLogWriter]
})
export class AdminErrorsDataModule {}
