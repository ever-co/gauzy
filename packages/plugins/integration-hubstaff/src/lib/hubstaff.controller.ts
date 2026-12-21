import { BadRequestException, Controller, Post, Body, Get, Param, UseGuards, Query } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { ApiTags } from '@nestjs/swagger';
import {
	IIntegrationTenant,
	IHubstaffOrganization,
	IHubstaffProject,
	IIntegrationMap,
	IIntegrationSetting,
	PermissionsEnum,
	ICreateHubstaffIntegrationInput,
	ID
} from '@gauzy/contracts';
import { PermissionGuard, Permissions, TenantPermissionGuard, UUIDValidationPipe } from '@gauzy/core';
import { HubstaffAccess, HubstaffService, IHubstaffAccessTokenResponse } from './hubstaff.service';
import { HubstaffWaitBudget } from './hubstaff-request-pacer';

@ApiTags('Hubstaff Integrations')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.INTEGRATION_ADD, PermissionsEnum.INTEGRATION_EDIT)
@Controller('/integration/hubstaff')
export class HubstaffController {
	constructor(private readonly _hubstaffService: HubstaffService) {}

	/**
	 * The access a request's Hubstaff calls use: the stored token of the connection it names (a token the client sent
	 * beside it is ignored), or, from an API client that names none, the token it sent.
	 *
	 * @param integrationId The connection the request names, if any.
	 * @param token The token the client sent, if any.
	 * @param budget What the request may wait for Hubstaff in total: a sync's two hours unless a person waits on it.
	 * @throws BadRequestException for a connection id that is not a UUID, and for a request that names no connection
	 * and sends no token.
	 */
	private async access(
		integrationId: unknown,
		token: unknown,
		budget: HubstaffWaitBudget = HubstaffWaitBudget.forSync()
	): Promise<HubstaffAccess> {
		const named = !(integrationId === undefined || integrationId === null || integrationId === '');
		if (named && (typeof integrationId !== 'string' || !isUUID(integrationId))) {
			throw new BadRequestException('integrationId must be a UUID');
		}
		if (named) {
			return await this._hubstaffService.accessFor(integrationId as ID, undefined, budget);
		}
		if (typeof token !== 'string' || token.trim() === '') {
			throw new BadRequestException('Name a Hubstaff integration or send a Hubstaff token');
		}
		return await this._hubstaffService.accessFor(undefined, token, budget);
	}

	/**
	 * Get Hubstaff token by integration ID
	 *
	 * @param integrationId The ID of the integration
	 * @returns Integration setting containing the Hubstaff token
	 */
	@Get('/token/:integrationId')
	async getHubstaffTokenByIntegration(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID
	): Promise<IIntegrationSetting> {
		return await this._hubstaffService.getHubstaffToken(integrationId);
	}

	/**
	 * Refresh Hubstaff token by integration ID
	 *
	 * @param integrationId The ID of the integration
	 * @returns An object carrying the refreshed `access_token` and its optional metadata
	 * (`token_type`, `expires_in`, `scope`). The refresh token itself is rotated server-side and is
	 * deliberately NOT part of the response.
	 */
	@Get('/refresh-token/:integrationId')
	async refreshHubstaffTokenByIntegration(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID
	): Promise<IHubstaffAccessTokenResponse> {
		return await this._hubstaffService.refreshToken(integrationId);
	}

	/**
	 * Create a new Hubstaff integration
	 *
	 * @param body The input data for creating the integration
	 * @returns The created integration tenant
	 */
	@Post('/integration')
	async create(@Body() body: ICreateHubstaffIntegrationInput): Promise<IIntegrationTenant> {
		return await this._hubstaffService.addIntegration(body);
	}

	/**
	 * Get organizations from Hubstaff
	 *
	 * @param integrationId The connection whose stored token is used
	 * @param token The token of an API client that names no connection
	 * @returns List of Hubstaff organizations
	 */
	@Get('/organizations')
	async getOrganizations(
		@Query('integrationId') integrationId: ID,
		@Query('token') token: string
	): Promise<IHubstaffOrganization[]> {
		// A person waits on the page for this list: at most twenty seconds for Hubstaff, then 429.
		return await this._hubstaffService.fetchOrganizations(
			await this.access(integrationId, token, HubstaffWaitBudget.forPage())
		);
	}

	/**
	 * Get projects for a specific organization from Hubstaff
	 *
	 * @param organizationId The ID of the organization
	 * @param integrationId The connection whose stored token is used
	 * @param token The token of an API client that names no connection
	 * @returns List of projects for the organization
	 */
	@Get('/projects/:organizationId')
	async getProjects(
		@Param('organizationId') organizationId: ID,
		@Query('integrationId') integrationId: ID,
		@Query('token') token: string
	): Promise<IHubstaffProject[]> {
		return await this._hubstaffService.fetchOrganizationProjects({
			token: await this.access(integrationId, token, HubstaffWaitBudget.forPage()),
			organizationId
		});
	}

	/**
	 * Sync projects data with Hubstaff
	 *
	 * @param input The input data for syncing projects
	 * @returns List of integration maps after syncing
	 */
	@Post('/sync-projects')
	async syncProjects(@Body() input: any): Promise<IIntegrationMap[]> {
		return await this._hubstaffService.syncProjects({
			...input,
			token: await this.access(input?.integrationId, input?.token)
		});
	}

	/**
	 * Sync organizations data with Hubstaff
	 *
	 * @param input The input data for syncing organizations
	 * @returns List of integration maps after syncing
	 */
	@Post('/sync-organizations')
	async syncOrganizations(@Body() input: any): Promise<IIntegrationMap[]> {
		return await this._hubstaffService.syncOrganizations({
			...input,
			token: await this.access(input?.integrationId, input?.token)
		});
	}

	/**
	 * Automatically sync data for an integration with Hubstaff
	 *
	 * @param integrationId The ID of the integration
	 * @param body The input data for auto-sync
	 * @returns Result of the auto-sync operation
	 */
	@Post('/auto-sync/:integrationId')
	async autoSync(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID,
		@Body() body
	): Promise<Object[]> {
		return await this._hubstaffService.autoSync({
			...body,
			integrationId,
			token: await this.access(integrationId, undefined)
		});
	}
}
