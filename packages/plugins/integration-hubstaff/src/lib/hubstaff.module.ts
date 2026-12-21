import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { ConfigModule } from '@gauzy/config';
import {
	EmployeeNotificationModule,
	EventOutboxModule,
	GraphqlSubscriptionModule,
	IntegrationEntitySettingModule,
	IntegrationEntitySettingTiedModule,
	IntegrationMapModule,
	IntegrationModule,
	IntegrationSettingModule,
	IntegrationTenantModule,
	OperationModule,
	OrganizationModule,
	OrganizationProjectModule,
	RoleModule,
	RolePermissionModule,
	ScreenshotModule,
	TimeLogModule,
	UserModule
} from '@gauzy/core';
import { HUBSTAFF_API_URL } from './hubstaff.config';
import { HubstaffService } from './hubstaff.service';
import { HubstaffCredentialService } from './hubstaff-credential.service';
import { HubstaffApiClient } from './hubstaff-api.client';
import { HubstaffController } from './hubstaff.controller';
import { HubstaffAuthorizationController } from './hubstaff-authorization.controller';
import { HubstaffSyncState, TypeOrmHubstaffSyncStateRepository } from './entities/hubstaff-sync-state.entity';
import { HubstaffSyncStateService } from './hubstaff-sync-state.service';
import { HubstaffSyncController } from './hubstaff-sync.controller';
import { HubstaffSyncRunService } from './hubstaff-sync-run.service';
import { HubstaffSyncEvents } from './hubstaff-sync.events';
import { HubstaffSyncStreamedEvents } from './hubstaff-sync-streamed-events';

/** The plugin's own tables. */
export const HUBSTAFF_ENTITIES = [HubstaffSyncState];


@Module({
	imports: [
		HttpModule.register({ baseURL: HUBSTAFF_API_URL }),
		CqrsModule,
		TypeOrmModule.forFeature(HUBSTAFF_ENTITIES),
		MikroOrmModule.forFeature(HUBSTAFF_ENTITIES),
		ConfigModule,
		IntegrationEntitySettingModule,
		IntegrationEntitySettingTiedModule,
		IntegrationMapModule,
		IntegrationModule,
		IntegrationSettingModule,
		IntegrationTenantModule,
		OperationModule,
		EventOutboxModule,
		// The subscription catalogue the run's outbox facts are declared with: see `HubstaffSyncStreamedEvents`
		GraphqlSubscriptionModule,
		EmployeeNotificationModule,
		OrganizationModule,
		OrganizationProjectModule,
		RoleModule,
		RolePermissionModule,
		ScreenshotModule,
		TimeLogModule,
		UserModule
	],
	controllers: [HubstaffAuthorizationController, HubstaffController, HubstaffSyncController],
	providers: [
		HubstaffApiClient,
		HubstaffCredentialService,
		HubstaffService,
		HubstaffSyncRunService,
		HubstaffSyncEvents,
		HubstaffSyncStreamedEvents,
		HubstaffSyncStateService,
		TypeOrmHubstaffSyncStateRepository
	]
})
export class HubstaffModule {}
