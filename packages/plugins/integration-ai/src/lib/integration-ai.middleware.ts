import { Inject, Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { Request, Response, NextFunction } from 'express';
import { ID, IIntegrationSetting, IntegrationEnum, RolesEnum } from '@gauzy/contracts';
import { arrayToObject, isNotEmpty } from '@gauzy/utils';
import { ConnectionEntityManager, IntegrationTenantService, UserOrganization } from '@gauzy/core';
import { RequestConfigProvider } from './request-config.provider';

/**
 * The `tenantId` claim of the request's bearer token, read without verifying the token, or undefined.
 *
 * This middleware runs before authentication, and it used to take the tenant from the `tenant-id` header or the body:
 * a signed-in user of one tenant who named another tenant there had that tenant's Gauzy AI and OpenAI keys loaded for
 * the request, and the job routes then called Gauzy AI with them. The token's own claim names the caller's tenant. It
 * is only decoded here, as `TenantSettingsMiddleware` does: every route this middleware serves runs after the
 * AuthGuard has verified the token, so the keys of a tenant named by a forged token never reach a handler.
 *
 * @param authorization The `Authorization` header.
 */
export function bearerTenantId(authorization: string | undefined): string | undefined {
	const tenantId = bearerClaims(authorization)?.['tenantId'];
	return typeof tenantId === 'string' && tenantId ? tenantId : undefined;
}

function bearerClaims(authorization: string | undefined): Record<string, unknown> | undefined {
	const payload = /^Bearer\s+([^.\s]+)\.([^.\s]+)\.[^\s]*$/i.exec(authorization ?? '')?.[2];
	if (!payload) {
		return undefined;
	}
	try {
		return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) ?? undefined;
	} catch {
		return undefined;
	}
}

/** The roles that reach every organization of their tenant, a member of it or not. */
const TENANT_ADMIN_ROLES: unknown[] = [RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN];

/** How long the absence of a Gauzy AI integration is remembered for an organization (milliseconds). */
export const INTEGRATION_ABSENCE_TTL_MS = 60 * 1000;

@Injectable()
export class IntegrationAIMiddleware implements NestMiddleware {
	private readonly logger = new Logger(IntegrationAIMiddleware.name);

	constructor(
		@Inject(CACHE_MANAGER) private cacheManager: Cache,
		private readonly _integrationTenantService: IntegrationTenantService,
		private readonly _requestConfigProvider: RequestConfigProvider,
		private readonly _manager: ConnectionEntityManager
	) {}

	/**
	 * Whether the caller may use the keys of this organization, which a header or the body names. The token's own
	 * claims answer for nearly every request; a member whose token is for another organization is looked up.
	 */
	private async reachesOrganization(authorization: string | undefined, organizationId: ID): Promise<boolean> {
		const claims = bearerClaims(authorization) ?? {};
		if (claims['organizationId'] === organizationId || TENANT_ADMIN_ROLES.includes(claims['role'])) {
			return true;
		}
		const userId = claims['id'];
		if (typeof userId !== 'string' || !userId) {
			return false;
		}
		const memberships = await this._manager.getRepository(UserOrganization).count({
			where: {
				userId,
				organizationId,
				tenantId: bearerTenantId(authorization),
				isActive: true,
				isArchived: false
			}
		});
		return memberships > 0;
	}

	/**
	 * Middleware to handle setting up AI integration configuration headers based on request headers and body.
	 *
	 * @param request - The incoming HTTP request object.
	 * @param _response - The outgoing HTTP response object (not used directly).
	 * @param next - The callback function to invoke to pass control to the next middleware or route handler.
	 */
	async use(request: Request, _response: Response, next: NextFunction) {
		try {
			// The caller's tenant (never a header or the body: see bearerTenantId), and an organization within it
			const authorization = request.header('authorization');
			const tenantId = bearerTenantId(authorization);
			const organizationId = request.header('organization-id') || request.body?.organizationId;

			// Initialize custom headers
			request.headers['X-APP-ID'] = null;
			request.headers['X-API-KEY'] = null;
			request.headers['X-OPENAI-SECRET-KEY'] = null;
			request.headers['X-OPENAI-ORGANIZATION-ID'] = null;

			// Reset request configuration provider if no integration settings found
			this._requestConfigProvider.resetConfig();

			// Check if tenant and organization IDs are not empty
			const isScoped = isNotEmpty(tenantId) && isNotEmpty(organizationId);
			if (isScoped && (await this.reachesOrganization(authorization, organizationId))) {
				const cacheKey = `integrationTenantSettings_${tenantId}_${organizationId}_${IntegrationEnum.GAUZY_AI}`;

				// Fetch integration settings from cache
				let integrationTenantSettings: IIntegrationSetting[] = await this.cacheManager.get(cacheKey);

				if (!integrationTenantSettings) {
					// Fetch integration settings from database if not in cache. A failed lookup throws (and is not
					// remembered below); null means the organization has no Gauzy AI integration.
					const fromDb = await this._integrationTenantService.findIntegrationTenantSettings({
						tenantId,
						organizationId,
						name: IntegrationEnum.GAUZY_AI
					});

					if (fromDb && fromDb.settings) {
						integrationTenantSettings = fromDb.settings;

						const ttl = 5 * 60 * 1000; // 5 min caching period for Integration Tenant Settings
						await this.cacheManager.set(cacheKey, integrationTenantSettings, ttl);
					} else {
						// Most organizations have no Gauzy AI integration: remember that too (an empty list), for a
						// shorter while, or every request of theirs reads the database again (and logs "record not
						// found"). A newly connected integration is picked up within the minute. Only a confirmed
						// absence gets here: a lookup that failed has thrown, so it is retried on the next request.
						integrationTenantSettings = [];
						await this.cacheManager.set(cacheKey, integrationTenantSettings, INTEGRATION_ABSENCE_TTL_MS);
					}
				}

				// Process integration settings if available
				if (integrationTenantSettings && integrationTenantSettings.length > 0) {
					const settings = arrayToObject(integrationTenantSettings, 'settingsName', 'settingsValue');

					const { apiKey, apiSecret, openAiSecretKey, openAiOrganizationId } = settings;

					// Update custom headers and request configuration with API key and secret
					if (apiKey && apiSecret) {
						request.headers['X-APP-ID'] = apiKey;
						request.headers['X-API-KEY'] = apiSecret;

						// Add OpenAI secret key if available
						if (isNotEmpty(openAiSecretKey)) {
							request.headers['X-OPENAI-SECRET-KEY'] = openAiSecretKey;
						}

						// Add OpenAI organization ID if available
						if (isNotEmpty(openAiOrganizationId)) {
							request.headers['X-OPENAI-ORGANIZATION-ID'] = openAiOrganizationId;
						}

						// Set configuration in the requestConfigProvider
						this._requestConfigProvider.setConfig({
							apiKey,
							apiSecret,
							...(isNotEmpty(openAiSecretKey) && { openAiSecretKey }),
							...(isNotEmpty(openAiOrganizationId) && { openAiOrganizationId })
						});
					}
				}
			}
		} catch {
			// The error, request URL and headers can all contain employee data or credentials.
			this.logger.warn('Gauzy AI integration settings unavailable.');
		}

		// Continue to the next middleware or route handler
		next();
	}
}
