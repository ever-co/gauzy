import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { IdempotencyModule } from '../idempotency/idempotency.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { OfflineException } from './offline-exception.entity';
import { OfflineExceptionService } from './offline-exception.service';
import { OfflineOperation } from './offline-operation.entity';
import { OfflineOperationService } from './offline-operation.service';
import { OFFLINE_OPERATION_KINDS, OfflineOperationKindRegistry } from './offline-operation-kinds.registry';
import { OfflineSyncController } from './offline-sync.controller';
import { OfflineSyncService } from './offline-sync.service';
import { MikroOrmOfflineExceptionRepository } from './repository/mikro-orm-offline-exception.repository';
import { MikroOrmOfflineOperationRepository } from './repository/mikro-orm-offline-operation.repository';
import { TypeOrmOfflineExceptionRepository } from './repository/type-orm-offline-exception.repository';
import { TypeOrmOfflineOperationRepository } from './repository/type-orm-offline-operation.repository';

/**
 * The platform's one offline sync: the log of the operations devices captured offline, the exceptions they
 * became, and the registry of the kinds the features contribute. A feature imports this module and registers its
 * kinds through `OFFLINE_OPERATION_KINDS`.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature([OfflineOperation, OfflineException]),
		MikroOrmModule.forFeature([OfflineOperation, OfflineException]),
		IdempotencyModule,
		// For the guards: `TenantPermissionGuard` resolves the caller's role permissions.
		RolePermissionModule
	],
	controllers: [OfflineSyncController],
	providers: [
		OfflineOperationKindRegistry,
		{ provide: OFFLINE_OPERATION_KINDS, useExisting: OfflineOperationKindRegistry },
		OfflineOperationService,
		OfflineExceptionService,
		OfflineSyncService,
		TypeOrmOfflineOperationRepository,
		MikroOrmOfflineOperationRepository,
		TypeOrmOfflineExceptionRepository,
		MikroOrmOfflineExceptionRepository
	],
	exports: [
		OfflineOperationKindRegistry,
		OFFLINE_OPERATION_KINDS,
		OfflineSyncService,
		TypeOrmOfflineOperationRepository,
		MikroOrmOfflineOperationRepository,
		TypeOrmOfflineExceptionRepository,
		MikroOrmOfflineExceptionRepository
	]
})
export class OfflineSyncModule {}
