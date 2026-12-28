import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { IAuthResponse, IOrganization } from '@gauzy/contracts';
import { Store } from '../store/store.service';
import { AuthService } from '../auth/auth.service';
import { ToastrService } from '../notification/toastr.service';

/**
 * Service responsible for switching organization context.
 *
 * When a user switches organizations within the same tenant, this service:
 * 1. Calls the backend to generate a new JWT with the correct employeeId for the target organization
 * 2. Updates the store with the new tokens and user data
 * 3. Updates the selected organization in the store
 *
 * This ensures that the JWT always contains the correct employeeId for the current organization,
 * supporting the 1:N relationship between User and Employee.
 */
@Injectable({ providedIn: 'root' })
export class OrganizationContextService {
	private readonly store = inject(Store);
	private readonly authService = inject(AuthService);
	private readonly toastrService = inject(ToastrService);
	private pendingSwitch?: { generation: number };

	/** The displayed choice alone does not establish a persisted organization context. */
	isSelected(organization: IOrganization): boolean {
		return (
			!!organization.id &&
			this.store.selectedOrganization?.id === organization.id &&
			this.store.organizationId === organization.id
		);
	}

	/** Discard a delayed membership list or switch result after a change of login or organization. */
	captureContext(): () => boolean {
		const { user, userId, tenantId, organizationId, loginGeneration } = this.store;
		// The refresh interceptor rotates access tokens during the same login. Token loss
		// and store.clear() advance loginGeneration, even for a return as the same member.
		const authenticated = !!this.store.token;
		const memberId = user?.id;
		const memberTenant = user?.tenantId;
		const lastOrganizationId = user?.lastOrganizationId;
		const selectedId = this.store.selectedOrganization?.id;
		return () => {
			// A preferences save replaces the user object while the sign-in stays the same.
			const current = this.store.user;
			return (
				this.store.loginGeneration === loginGeneration &&
				current?.id === memberId &&
				current?.tenantId === memberTenant &&
				current?.lastOrganizationId === lastOrganizationId &&
				this.store.userId === userId &&
				this.store.tenantId === tenantId &&
				!!this.store.token === authenticated &&
				this.store.organizationId === organizationId &&
				this.store.selectedOrganization?.id === selectedId
			);
		};
	}

	/**
	 * Switch to a different organization within the same workspace.
	 * This generates a new JWT with the correct employeeId for the target organization.
	 *
	 * @param organization The organization to switch to
	 * @returns Promise that resolves when the switch is complete
	 */
	async switchOrganization(organization: IOrganization): Promise<boolean> {
		const generation = this.store.loginGeneration;
		if (!organization?.id || (this.pendingSwitch && this.pendingSwitch.generation === generation)) return false;
		if (this.isSelected(organization)) return true;

		const current = this.captureContext();
		const pending = { generation };
		this.pendingSwitch = pending;
		try {
			// Call the backend to switch organization and get new tokens
			const response = await firstValueFrom(
				this.authService.switchOrganization(organization.id).pipe(
					catchError((error) => {
						console.error('[OrganizationContextService] Switch organization failed:', error);
						throw error;
					})
				)
			);

			if (!current()) return false;
			if (!response) {
				this.toastrService.danger('WORKSPACES.SWITCH.ORGANIZATION_FAILED');
				return false;
			}

			// Apply the new authentication data
			const applied = this.applyOrganizationData(response, organization);
			if (!applied) {
				this.toastrService.danger('WORKSPACES.SWITCH.ORGANIZATION_APPLY_FAILED');
				return false;
			}

			return true;
		} catch (error) {
			if (!current()) return false;
			console.error('[OrganizationContextService] Error switching organization:', error);
			this.toastrService.danger('WORKSPACES.SWITCH.ORGANIZATION_FAILED_TRY_AGAIN');
			return false;
		} finally {
			// An earlier login's response cannot unlock a newer request.
			if (this.pendingSwitch === pending) this.pendingSwitch = undefined;
		}
	}

	/**
	 * Apply the new organization data to the store after a successful switch.
	 *
	 * @param response The auth response from the switch organization API
	 * @param organization The target organization
	 * @returns true if applied successfully, false if validation failed
	 */
	private applyOrganizationData(response: IAuthResponse, organization: IOrganization): boolean {
		const { user, token, refresh_token } = response;

		// Validate required fields before updating store
		if (
			!token ||
			!user ||
			(this.store.userId && user.id !== this.store.userId) ||
			(this.store.tenantId && user.tenantId !== this.store.tenantId) ||
			(user.lastOrganizationId && user.lastOrganizationId !== organization.id)
		) {
			console.error('[OrganizationContextService] Invalid organization switch response');
			return false;
		}

		// Update tokens
		this.store.token = token;
		if (refresh_token) {
			this.store.refresh_token = refresh_token;
		}

		// Update user with new employee context
		this.store.user = user;

		// Update organization context
		this.store.selectedOrganization = organization;
		this.store.organizationId = organization.id;
		this.store.selectedEmployee = null;

		console.info(`[OrganizationContextService] Switched to organization: ${organization.name}`);
		return true;
	}

	/**
	 * Initialize the service.
	 *
	 * @deprecated This method is retained for backward compatibility with AppInitService.
	 * Organization switching is now done explicitly via switchOrganization().
	 * This will be removed in a future version.
	 */
	initialize(): void {
		// No-op: Organization switching is now explicit via switchOrganization()
	}
}
