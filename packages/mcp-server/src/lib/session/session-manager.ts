import { Logger } from '@nestjs/common';
import { SessionStore, SessionData, ConnectionData, SessionStoreConfig } from './session-store';
import { authManager, signInWaitMs } from '../common/auth-manager';
import { getAuthKey, runWithAuthKey } from '../common/auth-context';
import { sessionIdForLog } from '../common/error-utils';

const logger = new Logger('SessionManager');

export interface SessionCreateOptions {
	userId?: string;
	userEmail?: string;
	organizationId?: string;
	tenantId?: string;
	metadata?: Record<string, any>;
	ttl?: number;
	ipAddress?: string;
	userAgent?: string;
	loginSource?: 'api' | 'websocket' | 'http';
	autoAuthenticate?: boolean;
	/** Set when `userId` comes from a login. A user id a client sends is only its claim. */
	isUserSignedIn?: boolean;
}

export interface SessionValidationResult {
	valid: boolean;
	session?: SessionData;
	user?: {
		id: string;
		email?: string;
		organizationId?: string;
		tenantId?: string;
		permissions?: string[];
	};
	reason?: string;
}

export interface UserContext {
	userId: string;
	userEmail?: string;
	organizationId?: string;
	tenantId?: string;
	sessionId: string;
	connectionId?: string;
	permissions?: string[];
	metadata: Record<string, any>;
}

/** Told the id of a session deleted on purpose */
export type SessionDeletionListener = (sessionId: string) => void;

export class SessionManager {
	private static instance: SessionManager;
	private sessionStore: SessionStore;
	private _isInitialized = false;
	/**
	 * Told of each session deleted on purpose (DELETE /sse/session, the logout tool), so that a transport can abort
	 * the session's calls in progress. Not of one that expired or made room for a newer one of its user.
	 */
	private readonly deletionListeners = new Set<SessionDeletionListener>();

	private constructor(config?: Partial<SessionStoreConfig>) {
		this.sessionStore = new SessionStore(config);
	}

	public static getInstance(config?: Partial<SessionStoreConfig>): SessionManager {
		if (!SessionManager.instance) {
			SessionManager.instance = new SessionManager(config);
		}
		return SessionManager.instance;
	}

	/**
	 * Initialize the session manager
	 */
	public async initialize(): Promise<void> {
		if (this._isInitialized) {
			return;
		}

		// Initialize auth manager if not already done
		await authManager.initialize();

		this._isInitialized = true;
		logger.log('SessionManager initialized successfully');
	}

	/**
	 * Check if the session manager has been initialized
	 */
	public isInitialized(): boolean {
		return this._isInitialized;
	}

	/**
	 * Create a new session with optional authentication
	 */
	public async createSession(options: SessionCreateOptions = {}): Promise<SessionData> {
		const {
			userId,
			userEmail,
			organizationId,
			tenantId,
			metadata = {},
			ttl,
			ipAddress,
			userAgent,
			loginSource = 'api',
			autoAuthenticate = false,
			// Without a user id, the one below is read from the login of this caller
			isUserSignedIn = !userId
		} = options;

		let finalUserId = userId;
		let finalUserEmail = userEmail;
		let finalOrganizationId = organizationId;
		let finalTenantId = tenantId;

		// A session for the signed-in account, asked for while the server is still signing in at start, waits for that
		// sign-in (as a tool does): it found no user yet and was refused with "User ID is required"
		if (autoAuthenticate && !finalUserId) {
			await authManager.whenSignInSettled(signInWaitMs());
		}

		// If auto-authenticate is enabled and no user info provided, use auth manager.
		// Outside a session or OAuth call only the auto-login account may be bound, never another client's login.
		if (
			autoAuthenticate &&
			!finalUserId &&
			(getAuthKey() !== undefined || authManager.isSharedAutoLoginIdentity())
		) {
			if (authManager.isAuthenticated()) {
				finalUserId = authManager.getUserId() || undefined;
				finalOrganizationId = authManager.getOrganizationId() || undefined;
				finalTenantId = authManager.getTenantId() || undefined;
			} else {
				try {
					// Attempt to authenticate
					const loginSuccessful = await authManager.ensureValidToken();
					if (loginSuccessful) {
						finalUserId = authManager.getUserId() || undefined;
						finalOrganizationId = authManager.getOrganizationId() || undefined;
						finalTenantId = authManager.getTenantId() || undefined;
					}
				} catch (error) {
					logger.warn('Auto-authentication failed:', error);
					// Continue without authentication rather than failing the session creation
				}
			}
		}

		if (!finalUserId) {
			throw new Error('User ID is required to create a session');
		}

		// Add authentication context to metadata
		const enrichedMetadata = {
			...metadata,
			hasAuthToken: authManager.isAuthenticated(),
			authTokenExpiry: authManager.getAuthStatus().tokenExpiresAt,
			createdBy: 'SessionManager',
			sessionVersion: '1.0',
		};

		return this.sessionStore.createSession(
			finalUserId,
			finalUserEmail,
			finalOrganizationId,
			finalTenantId,
			enrichedMetadata,
			ttl,
			ipAddress,
			userAgent,
			loginSource,
			isUserSignedIn
		);
	}

	/**
	 * Validate session with comprehensive security checks
	 */
	public async validateSession(
		sessionId: string,
		ipAddress?: string,
		userAgent?: string,
		requireActiveAuth = true
	): Promise<SessionValidationResult> {
		const validation = this.sessionStore.validateSession(sessionId, ipAddress, userAgent);

		if (!validation.valid || !validation.session) {
			return validation;
		}

		const session = validation.session;

		// Check if authentication is still valid if required
		if (requireActiveAuth) {
			// The login kept for this session counts as well as the process-wide one
			const isAuthValid =
				(await this.validateAuthentication(session)) ||
				(await runWithAuthKey(session.id, () => this.validateAuthentication(session)));
			if (!isAuthValid) {
				try {
					// Try to refresh token if possible
					const refreshed =
						(await authManager.ensureValidToken()) ||
						(await runWithAuthKey(session.id, () => authManager.ensureValidToken()));
					if (!refreshed) {
						return {
							valid: false,
							reason: 'Authentication expired and refresh failed',
						};
					}
				} catch (error) {
					logger.error('Token refresh error during session validation:', error);
					return {
						valid: false,
						reason: 'Authentication validation error',
					};
				}
			}
		}

		// Build user context
		const user = {
			id: session.userId,
			email: session.userEmail,
			organizationId: session.organizationId,
			tenantId: session.tenantId,
			permissions: session.permissions,
		};

		return {
			valid: true,
			session,
			user,
		};
	}

	/**
	 * Get user context for a session
	 */
	public async getUserContext(sessionId: string, connectionId?: string): Promise<UserContext | null> {
		const session = this.sessionStore.getSession(sessionId);
		if (!session) {
			return null;
		}

		return {
			userId: session.userId,
			userEmail: session.userEmail,
			organizationId: session.organizationId,
			tenantId: session.tenantId,
			sessionId: session.id,
			connectionId,
			permissions: session.permissions,
			metadata: session.metadata,
		};
	}

	/**
	 * Add connection to session
	 */
	public addConnection(
		sessionId: string,
		connectionId: string,
		type: 'http' | 'websocket',
		metadata: Record<string, any> = {}
	): boolean {
		const enrichedMetadata = {
			...metadata,
			addedAt: new Date().toISOString(),
			version: '1.0',
		};

		const success = this.sessionStore.addConnection(sessionId, connectionId, type, enrichedMetadata);

		if (success) {
			logger.debug(`Connection ${connectionId} (${type}) added to session ${sessionIdForLog(sessionId)}`);
		}

		return success;
	}

	/**
	 * Remove connection from session
	 */
	public removeConnection(connectionId: string): boolean {
		const success = this.sessionStore.removeConnection(connectionId);

		if (success) {
			logger.debug(`Connection ${connectionId} removed`);
		}

		return success;
	}

	/**
	 * Update session activity and metadata
	 */
	public updateSessionActivity(
		sessionId: string,
		metadata?: Record<string, any>,
		extendTTL?: number
	): boolean {
		const updated = this.sessionStore.updateSessionActivity(sessionId, metadata);

		if (updated && extendTTL) {
			this.sessionStore.extendSession(sessionId, extendTTL);
		}

		return updated;
	}

	/**
	 * Destroy session and all its connections
	 */
	public destroySession(sessionId: string): boolean {
		const destroyed = this.sessionStore.destroySession(sessionId);
		if (destroyed) {
			this.announceDeletion([sessionId]);
		}
		return destroyed;
	}

	/**
	 * Invalidate all sessions for a user (useful for logout)
	 */
	public invalidateUserSessions(userId: string): number {
		// One that expired but was still stored is deleted on purpose too: it is counted, and told of, with the others
		const deleted = this.sessionStore.deleteUserSessions(userId);
		this.announceDeletion(deleted);
		return deleted.length;
	}

	/**
	 * Tells `listener` of each session deleted on purpose from now on (see `deletionListeners`)
	 * @returns What stops telling it
	 */
	public onSessionDeleted(listener: SessionDeletionListener): () => void {
		this.deletionListeners.add(listener);
		return () => this.deletionListeners.delete(listener);
	}

	private announceDeletion(sessionIds: string[]): void {
		for (const sessionId of sessionIds) {
			for (const listener of this.deletionListeners) {
				try {
					listener(sessionId);
				} catch (error) {
					// One listener's failure neither keeps the others from hearing nor undoes the deletion
					logger.warn(`A listener failed on the deletion of a session: ${String(error)}`);
				}
			}
		}
	}

	/**
	 * Get session by ID
	 */
	public getSession(sessionId: string): SessionData | null {
		return this.sessionStore.getSession(sessionId);
	}

	/**
	 * Whether the caller of this OAuth token may use the session: it belongs to the first one that does, as its tools
	 * run with the Gauzy login made in it. A token that names nobody is not told apart.
	 */
	public admitsTokenOf(sessionId: string, caller: { subject?: string; clientId?: string }): boolean {
		const session = this.getSession(sessionId);
		const owner = caller.subject ? `subject:${caller.subject}` : caller.clientId && `client:${caller.clientId}`;
		if (!session || !owner) {
			return true;
		}
		session.oauthOwner ??= owner;
		return session.oauthOwner === owner;
	}

	/**
	 * Get all active sessions for a user
	 */
	public getUserSessions(userId: string): SessionData[] {
		return this.sessionStore.getUserSessions(userId);
	}

	/**
	 * Get connection information
	 */
	public getConnection(connectionId: string): ConnectionData | null {
		return this.sessionStore.getConnection(connectionId);
	}

	/**
	 * Get session connections
	 */
	public getSessionConnections(sessionId: string): ConnectionData[] {
		return this.sessionStore.getSessionConnections(sessionId);
	}

	/**
	 * Cleanup expired sessions
	 */
	public cleanup(): { sessionsRemoved: number; connectionsRemoved: number } {
		return this.sessionStore.cleanup();
	}

	/**
	 * Get session statistics
	 */
	public getStats() {
		return this.sessionStore.getStats();
	}

	/**
	 * Get session metrics
	 */
	public getMetrics() {
		return this.sessionStore.getMetrics();
	}

	/**
	 * Check if a user is authorized for specific actions
	 */
	public async checkUserAuthorization(
		sessionId: string,
		requiredPermissions: string[] = [],
		organizationId?: string,
		tenantId?: string
	): Promise<{ authorized: boolean; reason?: string }> {
		const session = this.sessionStore.getSession(sessionId);

		if (!session) {
			return { authorized: false, reason: 'Session not found' };
		}

		// Check organization isolation
		if (organizationId && session.organizationId !== organizationId) {
			return { authorized: false, reason: 'Organization access denied' };
		}

		// Check tenant isolation
		if (tenantId && session.tenantId !== tenantId) {
			return { authorized: false, reason: 'Tenant access denied' };
		}

		// Check permissions if specified
		if (requiredPermissions.length > 0 && session.permissions) {
			const sessionPermSet = new Set(session.permissions);
			const hasPermissions = requiredPermissions.every(permission =>
				sessionPermSet.has(permission)
			);
			if (!hasPermissions) {
				return {
					authorized: false,
					reason: `Missing required permissions: ${requiredPermissions.join(', ')}`
				};
			}
		}

		return { authorized: true };
	}

	/**
	 * Create session from authenticated user
	 */
	public async createSessionFromAuth(
		options: Omit<SessionCreateOptions, 'autoAuthenticate' | 'isUserSignedIn'> = {}
	): Promise<SessionData> {
		if (!authManager.isAuthenticated()) {
			throw new Error('User must be authenticated to create session');
		}

		const session = await this.createSession({
			...options,
			userId: authManager.getUserId() || undefined,
			organizationId: authManager.getOrganizationId() || undefined,
			tenantId: authManager.getTenantId() || undefined,
			autoAuthenticate: false, // Already authenticated
			isUserSignedIn: true
		});
		// The new session keeps this login when it is used later over HTTP or WebSocket
		authManager.copyLoginToKey(session.id);
		return session;
	}

	/**
	 * Shutdown the session manager
	 */
	public shutdown(): void {
		this.sessionStore.shutdown();
		this._isInitialized = false;
		logger.log('SessionManager shutdown completed');
	}

	/**
	 * Check if current authentication is valid for session
	 */
	private async validateAuthentication(session: SessionData): Promise<boolean> {
		if (!authManager.isAuthenticated()) {
			return false;
		}

		const authUserId = authManager.getUserId();
		const authOrgId = authManager.getOrganizationId();
		const authTenantId = authManager.getTenantId();

		// Validate user ID match
		if (session.userId !== authUserId) {
			return false;
		}

		// Validate organization match if both are available
		if (session.organizationId && authOrgId && session.organizationId !== authOrgId) {
			return false;
		}

		// Validate tenant match if both are available
		if (session.tenantId && authTenantId && session.tenantId !== authTenantId) {
			return false;
		}

		return true;
	}
}

// Export singleton instance
export const sessionManager = SessionManager.getInstance();
