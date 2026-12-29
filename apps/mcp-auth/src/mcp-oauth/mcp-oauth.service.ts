import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { OAuth2AuthorizationServer, UserInfo, oAuth2ClientManager } from '@gauzy/auth';
import { OAuthUserService } from '../user/oauth-user.service';
import { IUser } from '@gauzy/contracts';
import { buildRedisUrl } from '@gauzy/utils';

/**
 * Extended user interface with additional fields that may be present
 * on the user object but are not part of the base IUser interface
 */
interface ExtendedMcpUser extends Omit<IUser, 'emailVerifiedAt'> {
	defaultOrganizationId?: string;
	emailVerifiedAt?: Date | string | null;
	imageUrl?: string | null;
}

/**
 * MCP OAuth Service
 *
 * This service wires the generic OAuth2AuthorizationServer from @gauzy/auth
 */
@Injectable()
export class McpOAuthService implements OnModuleInit {
	private readonly logger = new Logger(McpOAuthService.name);
	private oauthServer: OAuth2AuthorizationServer;

	constructor(private readonly userService: OAuthUserService) {
		// Validate required environment variable
		if (!process.env.MCP_AUTH_SESSION_SECRET || process.env.MCP_AUTH_SESSION_SECRET.trim() === '') {
			throw new Error(
				'MCP_AUTH_SESSION_SECRET environment variable is required but not set. Please configure a secure session secret.'
			);
		}

		// Initialize OAuth server with configuration
		const port = process.env.MCP_AUTH_PORT || 3003;
		const baseUrl = process.env.MCP_AUTH_JWT_ISSUER || `http://localhost:${port}`;

		// Build Redis URL from REDIS_URL or individual parameters
		const redisUrl = (() => {
			if (process.env.REDIS_ENABLED !== 'true') {
				return undefined;
			}

			const url = buildRedisUrl(process.env);
			if (url) {
				return url;
			}

			// If neither REDIS_URL nor required individual parameters are provided, log warning
			console.warn(
				'Redis is enabled but neither REDIS_URL nor REDIS_HOST/REDIS_PORT are configured. Redis will not be used.'
			);
			return undefined;
		})();

		this.oauthServer = new OAuth2AuthorizationServer({
			issuer: process.env.MCP_AUTH_JWT_ISSUER || baseUrl,
			baseUrl: baseUrl,
			audience: process.env.MCP_AUTH_JWT_AUDIENCE || 'gauzy-mcp-api',
			enableClientRegistration: true,
			authorizationEndpoint: '/oauth2/authorize',
			tokenEndpoint: '/oauth2/token',
			jwksEndpoint: '/.well-known/jwks.json',
			loginEndpoint: '/oauth2/login',
			registrationEndpoint: '/oauth2/register',
			introspectionEndpoint: '/oauth2/introspect',
			userInfoEndpoint: '/oauth2/userinfo',
			sessionSecret: process.env.MCP_AUTH_SESSION_SECRET,
			redisUrl: redisUrl,
			// Wire providers up-front to satisfy constructor validation
			userAuthenticator: async ({ email, password, request }) => {
				const user = await this.userService.authenticateMcpUser(email, password, request);
				if (!user) return null;

				return this.mapMcpUserToAuthPayload(user);
			},
			userInfoProvider: async (userId: string) => {
				const user = await this.userService.getMcpUserInfo(userId);
				if (!user) return null;

				return this.mapMcpUserToAuthPayload(user);
			},
			// Revokes the tokens of users deactivated since they signed in, within a minute
			inactiveUsersProvider: (userIds: string[]) => this.userService.findUsersWhoCannotSignIn(userIds)
		});
	}

	/**
	 * Maps an MCP user to the auth payload object
	 * Extracts and transforms user data for OAuth authentication
	 *
	 * @param user - The user object from the database
	 * @returns Auth payload object with user information, or null if required fields are missing
	 */
	private mapMcpUserToAuthPayload(user: IUser): UserInfo | null {
		// Validate required fields
		if (!user.id || !user.email || !user.tenantId) {
			return null;
		}

		// Cast to extended user type for accessing optional fields
		const extendedUser = user as ExtendedMcpUser;

		// An organization the user is still active in, never one they were deactivated in
		const membership = user.organizations?.find((member) => member.isActive && !member.isArchived);
		const organizationId = membership?.organization?.id || extendedUser.defaultOrganizationId;

		return {
			userId: user.id,
			email: user.email,
			name: user.firstName && user.lastName ? `${user.firstName} ${user.lastName}` : user.email,
			organizationId,
			tenantId: user.tenantId,
			roles: user.role ? [user.role.name] : [],
			emailVerified: user.isEmailVerified ?? !!extendedUser.emailVerifiedAt,
			picture: extendedUser.imageUrl
		};
	}

	async onModuleInit() {
		// Pre-register well-known MCP clients (ChatGPT, Claude) as public clients
		await oAuth2ClientManager.registerDefaultClients();
		await this.registerMcpServer();
	}

	/**
	 * Registers the MCP server as the resource server that may introspect tokens, with the credentials it is
	 * configured to present (the same two variables on both services). Without them the MCP server cannot check
	 * a bearer token, so it refuses every caller that is not on its own machine.
	 */
	private async registerMcpServer(): Promise<void> {
		const clientId = process.env.MCP_AUTH_INTROSPECTION_CLIENT_ID;
		const clientSecret = process.env.MCP_AUTH_INTROSPECTION_CLIENT_SECRET;
		if (!clientId && !clientSecret) {
			this.logger.warn(
				'MCP_AUTH_INTROSPECTION_CLIENT_ID / MCP_AUTH_INTROSPECTION_CLIENT_SECRET are not set: no resource server may introspect tokens'
			);
			return;
		}
		try {
			await oAuth2ClientManager.registerResourceServer(clientId ?? '', clientSecret ?? '');
		} catch (error) {
			this.logger.error(`The MCP server was not registered for token introspection: ${(error as Error).message}`);
		}
	}

	/**
	 * Get the Express app with OAuth routes
	 */
	getOAuthApp() {
		return this.oauthServer.getApp();
	}

	/**
	 * Get server statistics
	 */
	getStats() {
		return this.oauthServer.getStats();
	}
}
