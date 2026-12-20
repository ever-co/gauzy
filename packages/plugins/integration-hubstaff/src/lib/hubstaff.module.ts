import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { ConfigModule } from '@gauzy/config';
import {
	IntegrationEntitySettingModule,
	IntegrationEntitySettingTiedModule,
	IntegrationMapModule,
	IntegrationModule,
	IntegrationSettingModule,
	IntegrationTenantModule,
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

@Module({
	imports: [
		HttpModule.register({ baseURL: HUBSTAFF_API_URL }),
		CqrsModule,
		ConfigModule,
		IntegrationEntitySettingModule,
		IntegrationEntitySettingTiedModule,
		IntegrationMapModule,
		IntegrationModule,
		IntegrationSettingModule,
		IntegrationTenantModule,
		OrganizationModule,
		OrganizationProjectModule,
		RoleModule,
		RolePermissionModule,
		ScreenshotModule,
		TimeLogModule,
		UserModule
	],
	controllers: [HubstaffAuthorizationController, HubstaffController],
	providers: [HubstaffApiClient, HubstaffCredentialService, HubstaffService]
})
export class HubstaffModule {}
