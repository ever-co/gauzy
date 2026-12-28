import { Component, OnInit, OnDestroy, AfterViewInit, Input, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { catchError, distinctUntilChanged, filter, map, of, tap } from 'rxjs';
import { Observable } from 'rxjs';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { uniq } from 'underscore';
import { IOrganization, CrudActionEnum, PermissionsEnum, ID } from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/ui-core/common';
import {
	NavigationService,
	OrganizationContextService,
	OrganizationEditStore,
	Store,
	ToastrService,
	UsersOrganizationsService
} from '@gauzy/ui-core/core';
import { entitySelectPanelClass } from '../entity-select-panel-class';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-organization-selector',
	templateUrl: './organization.component.html',
	styleUrls: ['./organization.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class OrganizationSelectorComponent implements AfterViewInit, OnInit, OnDestroy {
	public organizations: IOrganization[] = [];
	public selectedOrganization: IOrganization;
	public isOpen: boolean = false;
	private destroyed = false;
	private routeId?: ID;
	private switching = false;
	private pendingRoute?: () => void;
	public hasEditOrganization$: Observable<boolean>;

	/**
	 * Input properties for component customization.
	 *
	 * @property addTag - Whether adding new tags is allowed (default: true).
	 */
	@Input() addTag: boolean = true;

	/**
	 * Extra class(es) for the DROPDOWN PANEL, not for this component.
	 *
	 * The header passes `header-entity-select` so its panels can be set in the header band's
	 * text; see `.ng-dropdown-panel.header-entity-select` in `_overrides.scss`.
	 */
	@Input() dropdownClass: string;

	/**
	 * The class list ng-select puts on its appended panel. See `entitySelectPanelClass()` for
	 * why an appended panel needs the whole list rebuilt rather than added to.
	 */
	get panelClass(): string | null {
		return entitySelectPanelClass(this.dropdownClass, 'organization-entity-select');
	}

	constructor(
		private readonly _router: Router,
		private readonly _toastrService: ToastrService,
		private readonly _store: Store,
		private readonly _userOrganizationService: UsersOrganizationsService,
		private readonly _organizationEditStore: OrganizationEditStore,
		private readonly _activatedRoute: ActivatedRoute,
		private readonly _navigationService: NavigationService,
		private readonly _organizationContextService: OrganizationContextService
	) {}

	async ngOnInit() {
		this.initializePermissions();
		this.loadSelectedOrganization();

		await this.loadOrganizations();
	}

	private observeRoute(userId: ID, tenantId: ID): void {
		const { loginGeneration } = this._store;
		const isCurrent = () =>
			!this.destroyed &&
			this._store.loginGeneration === loginGeneration &&
			this.isCurrentMember(userId, tenantId);
		// Angular replays the startup URL synchronously. Capture it for restoration in
		// the same subscription that will receive every later selection.
		let restoring = true;
		this._activatedRoute.queryParams
			.pipe(
				map((query) => query.organizationId),
				distinctUntilChanged(),
				untilDestroyed(this)
			)
			.subscribe((id) => {
				this.routeId = id;
				if (restoring) return;
				const apply = () => {
					if (id && isCurrent()) void this.selectOrganizationById(id);
				};
				// One authorized choice at a time. Even a route with no id supersedes an older choice.
				if (this.switching) this.pendingRoute = apply;
				else apply();
			});
		restoring = false;
	}

	/**
	 * Initializes the observable that determines if the user has edit permissions for organizations.
	 */
	private initializePermissions(): void {
		this.hasEditOrganization$ = this._store.userRolePermissions$.pipe(
			map(() => this._store.hasPermission(PermissionsEnum.ALL_ORG_EDIT)),
			catchError((error) => {
				console.error('Error checking permissions:', error);
				return of(false);
			}),
			untilDestroyed(this)
		);
	}

	/**
	 * Selects an organization and updates the store and query parameters accordingly.
	 * This method calls the backend to switch organization context and get a new JWT
	 * with the correct employeeId for the target organization.
	 *
	 * @param organization - The organization to select.
	 */
	public async selectOrganization(organization: IOrganization | null | undefined): Promise<void> {
		if (!organization) {
			this._toastrService.warning('TOASTR.MESSAGE.ORGANIZATION_SELECT_MISSING');
			console.warn('No organization provided to select.');
			return;
		}

		if (!this._organizationContextService.isSelected(organization)) {
			const { loginGeneration } = this._store;
			const success = await this.switchAndNavigate(organization);
			if (!success && !this.destroyed && this._store.loginGeneration === loginGeneration) {
				// ngModel has already displayed the attempted choice.
				this.selectedOrganization = this._store.selectedOrganization;
			}
		}
	}

	private async switchAndNavigate(organization: IOrganization): Promise<boolean> {
		if (this.switching) return false;
		this.switching = true;
		try {
			const success = await this._organizationContextService.switchOrganization(organization);
			if (!success || this.destroyed) return false;
			if (!this.pendingRoute && this.routeId !== organization.id) {
				await this.updateQueryParams({ organizationId: organization.id });
			}
			return true;
		} finally {
			this.switching = false;
			const resume = this.pendingRoute;
			this.pendingRoute = undefined;
			resume?.();
		}
	}

	/**
	 * Updates query parameters while preserving specified parameters.
	 *
	 * @param queryParams New query parameters to be added or updated.
	 */
	private async updateQueryParams(queryParams: { [key: string]: any }): Promise<void> {
		await this._navigationService.updateQueryParams(queryParams);
	}

	private isCurrentMember(userId: ID, tenantId: ID): boolean {
		const { user, token } = this._store;
		return (
			!!userId &&
			!!tenantId &&
			!!token &&
			this._store.userId === userId &&
			this._store.tenantId === tenantId &&
			user?.id === userId &&
			user?.tenantId === tenantId
		);
	}

	/**
	 * Loads and initializes the list of organizations for the current user.
	 * Retrieves organizations associated with the user, ensures uniqueness,
	 * and sets the selected organization in the store based on predefined logic.
	 */
	private async loadOrganizations(): Promise<void> {
		try {
			const { userId, tenantId } = this._store;
			if (!this.isCurrentMember(userId, tenantId)) return;
			const current = this._organizationContextService.captureContext();

			// Define base relations
			const relations = ['organization', 'organization.contact'];

			// Add feature organizations relations only if user has permission
			if (this._store.hasPermission(PermissionsEnum.ALL_ORG_VIEW)) {
				relations.push('organization.featureOrganizations', 'organization.featureOrganizations.feature');
			}

			// Fetch all organizations associated with the user
			const { items = [] } = await this._userOrganizationService.getAll(relations, { userId, tenantId });

			if (this.destroyed || !current()) return;
			const fetchedOrganizations: IOrganization[] = items
				.map(({ organization }) => organization)
				.filter((org) => !!org?.id && (!org.tenantId || org.tenantId === tenantId));

			// Remove duplicate organizations based on their ID
			this.organizations = uniq(fetchedOrganizations, 'id');

			// Start observing before the default switch can yield to another navigation.
			if (this.organizations.length) this.observeRoute(userId, tenantId);
			await this.selectAndSetOrganization(this.routeId);
		} catch (error) {
			// Handle errors during organization loading
			console.error('Failed to load organizations:', error);
		}
	}

	/**
	 * Use an authorized startup link, then a stored membership, default or first organization.
	 */
	private async selectAndSetOrganization(initialId?: ID): Promise<boolean> {
		if (!this.organizations.length) {
			this.resetStore();
			return false;
		}

		const { organizationId, selectedOrganization } = this._store;
		// A mismatched pair may be in the middle of a switch. Never pick another organization for it.
		if (selectedOrganization?.id && selectedOrganization.id !== organizationId) return false;
		const requested = this.organizations.find((org) => org.id === initialId);
		if (organizationId) {
			const stored = this.organizations.find((org) => org.id === organizationId);
			this._store.selectedOrganization = stored ?? null;
			if (!stored && !requested) return false;
		}

		if (requested) return this.switchAndNavigate(requested);
		if (organizationId) {
			await this.updateQueryParams({ organizationId });
			return true;
		}

		// A member without an employee organization needs the same authorized switch as a manual selection.
		const initial = this.organizations.find((org) => org.isDefault) ?? this.organizations[0];
		return this.switchAndNavigate(initial);
	}

	/**
	 * Loads the currently selected organization from the store and updates local state.
	 */
	private loadSelectedOrganization(): void {
		this._store.selectedOrganization$
			.pipe(
				distinctUntilChanged((prev, curr) => prev?.id === curr?.id),
				filter((organization: IOrganization | null) => !!organization),
				tap((organization: IOrganization) => {
					this.selectedOrganization = organization;
					this._store.featureOrganizations = organization.featureOrganizations || [];
				}),
				untilDestroyed(this)
			)
			.subscribe({
				error: (error) => {
					console.error('Error loading selected organization:', error);
					this._toastrService.error('TOASTR.MESSAGE.ORGANIZATION_LOAD_FAILED');
				}
			});
	}

	ngAfterViewInit() {
		this._organizationEditStore.organizationAction$
			.pipe(
				filter(({ action, organization }) => !!action && !!organization),
				tap(() => this._organizationEditStore.destroy()),
				untilDestroyed(this)
			)
			.subscribe(({ organization, action }) => {
				switch (action) {
					case CrudActionEnum.CREATED:
						this.createOrganization(organization);
						break;
					case CrudActionEnum.UPDATED:
						this.updateOrganization(organization);
						break;
					case CrudActionEnum.DELETED:
						this.deleteOrganization(organization);
						break;
					default:
						break;
				}
			});
	}

	/**
	 * Adds a new organization to the dropdown list.
	 *
	 * @param organization - The organization to add.
	 */
	public createOrganization(organization: IOrganization): void {
		// Initialize the organizations array if it's undefined or null
		const updatedOrganizations: IOrganization[] = [...(this.organizations ?? []), organization];

		// Filter out any empty or invalid entries, if necessary
		this.organizations = updatedOrganizations.filter(isNotEmpty);
	}

	/**
	 * Updates an existing organization in the dropdown list.
	 *
	 * @param organization - The organization with updated data.
	 */
	public async updateOrganization(organization: IOrganization): Promise<void> {
		// Check if the organization exists
		const exists = this.organizations.some((org) => org.id === organization.id);
		if (!exists) {
			console.log('updated organization not found: ', organization?.name);
			return;
		}

		try {
			// Update the organizations array immutably by mapping through existing organizations
			const updatedOrganizations = this.organizations.map((org) =>
				org.id === organization.id ? { ...org, ...organization } : org
			);

			// Update the store with the selected organization details
			await this.selectOrganization(organization);

			// Assign the filtered and updated organizations list
			this.organizations = updatedOrganizations.filter(isNotEmpty);
		} catch (error) {
			console.error('Error updating organization:', error);
			this._toastrService.error('TOASTR.MESSAGE.ORGANIZATION_UPDATE_FAILED');
		}
	}

	/**
	 * Deletes an organization from the dropdown list.
	 *
	 * @param organization - The organization to delete.
	 */
	public async deleteOrganization(organization: IOrganization): Promise<void> {
		if (!organization) {
			console.warn('No organization provided to delete.');
			return;
		}

		// Check if the organization exists
		const exists = this.organizations.some((org) => org.id === organization.id);
		if (!exists) {
			console.warn(`Delete failed: Organization with ID ${organization.id} not found.`);
			return;
		}

		try {
			// Remove the organization immutably by filtering it out
			const updatedOrganizations = this.organizations.filter((org) => org.id !== organization.id);

			// Assign the filtered and updated organizations list
			this.organizations = updatedOrganizations.filter(isNotEmpty);

			// Check if the deleted organization was the selected one
			if (this._store.selectedOrganization?.id === organization.id) {
				if (updatedOrganizations.length > 0) {
					// Select a random organization from the updated list
					const randomOrg = this.getRandomOrganization(updatedOrganizations);
					await this.selectOrganization(randomOrg);
				} else {
					// No organizations left; reset the store
					this.resetStore();
					console.warn('All organizations have been deleted. Store has been reset.');
				}
			}

			console.log(`Organization with ID ${organization.id} deleted successfully.`);
		} catch (error) {
			// Handle any errors that occur during deletion
			console.error(`Failed to delete organization with ID ${organization.id}`, error);
			this._toastrService.error(
				'TOASTR.MESSAGE.ORGANIZATION_DELETE_FAILED',
				undefined, // default title
				{ name: organization.name }
			);
		}
	}

	/**
	 * Creates a new organization entry and navigates to the organization's page to open the add dialog.
	 *
	 * @param name - The name of the new organization to be created.
	 * @returns A promise that resolves if the organization creation process is successful or returns early if permissions or required data are missing.
	 */
	createNew = async (name: string): Promise<void> => {
		// Check if the user has the required permissions
		if (!this._store.hasPermission(PermissionsEnum.ALL_ORG_EDIT)) {
			return;
		}

		// Ensure that both the selected organization and name are provided
		if (!this.selectedOrganization || !name) {
			return;
		}

		try {
			// Navigate to the organization's page and open the add dialog with the provided name
			await this._router.navigate(['/pages/organizations/'], {
				queryParams: { openAddDialog: true },
				state: { name, officialName: name }
			});
		} catch (error) {
			// Display an error message in case of any navigation failure
			this._toastrService.error(error);
		}
	};

	/**
	 * Selects an organization by its ID.
	 *
	 * @param organizationId - The ID of the organization to select.
	 */
	async selectOrganizationById(organizationId: ID): Promise<void> {
		const organization = this.organizations.find(
			(organization: IOrganization) => organization.id === organizationId
		);
		if (organization) {
			await this.selectOrganization(organization);
		}
	}

	/**
	 * Resets the store's selected organization, organization ID, and selected employee.
	 */
	private resetStore(): void {
		this._store.selectedOrganization = null;
		this._store.organizationId = null;
		this._store.selectedEmployee = null;
		console.info('Store reset: selectedOrganization, organizationId, and selectedEmployee have been cleared.');
	}

	/**
	 * Selects a random organization from the provided list.
	 *
	 * @param organizations - The list of organizations to select from.
	 * @returns A randomly selected organization.
	 */
	private getRandomOrganization(organizations: IOrganization[]): IOrganization {
		if (organizations.length === 0) {
			return null;
		}

		const randomIndex = Math.floor(Math.random() * organizations.length);
		return organizations[randomIndex];
	}

	ngOnDestroy() {
		this.destroyed = true;
	}
}
