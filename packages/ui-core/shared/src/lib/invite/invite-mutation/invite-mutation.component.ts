import { Component, Input, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { HttpStatusCode } from '@angular/common/http';
import {
	InvitationTypeEnum,
	IInvite,
	IOrganizationProject,
	IOrganizationContact,
	IOrganizationDepartment,
	IOrganization,
	IOrganizationTeam,
	PermissionsEnum
} from '@gauzy/contracts';
import { NbDialogRef } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { distinctUntilChanged, filter, map, skip, tap } from 'rxjs/operators';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslationBaseComponent } from '@gauzy/ui-core/i18n';
import {
	OrganizationContactService,
	OrganizationDepartmentsService,
	OrganizationProjectsService,
	OrganizationTeamsService,
	ToastrService
} from '@gauzy/ui-core/core';
import { Store } from '@gauzy/ui-core/core';
import { EmailInviteFormComponent } from '../forms/email-invite-form/email-invite-form.component';

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ga-invite-mutation',
    templateUrl: './invite-mutation.component.html',
    styleUrls: ['./invite-mutation.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class InviteMutationComponent extends TranslationBaseComponent implements OnInit {
	/*
	 * Getter & Setter for InvitationTypeEnum
	 */
	_invitationType: InvitationTypeEnum;
	get invitationType(): InvitationTypeEnum {
		return this._invitationType;
	}
	@Input() set invitationType(value: InvitationTypeEnum) {
		this._invitationType = value;
	}

	@ViewChild('emailInviteForm')
	emailInviteForm: EmailInviteFormComponent;

	public organizationProjects: IOrganizationProject[] = [];
	public organizationContacts: IOrganizationContact[] = [];
	public organizationDepartments: IOrganizationDepartment[] = [];
	public organizationTeams: IOrganizationTeam[] = [];

	public organization: IOrganization;

	constructor(
		private readonly dialogRef: NbDialogRef<InviteMutationComponent>,
		private readonly organizationProjectsService: OrganizationProjectsService,
		private readonly organizationContactService: OrganizationContactService,
		private readonly organizationDepartmentsService: OrganizationDepartmentsService,
		private readonly organizationTeamsService: OrganizationTeamsService,
		public readonly translateService: TranslateService,
		private readonly toastrService: ToastrService,
		private readonly store: Store
	) {
		super(translateService);
	}

	ngOnInit(): void {
		this.store.selectedOrganization$
			.pipe(
				filter((organization: IOrganization) => !!organization),
				tap((organization: IOrganization) => (this.organization = organization)),
				tap(() => this.loadOrganizationData()),
				untilDestroyed(this)
			)
			.subscribe();
		// The permissions can arrive after the organization: a change of ORG_CONTACT_VIEW loads the contacts again.
		this.store.userRolePermissions$
			.pipe(
				map(() => this.store.hasPermission(PermissionsEnum.ORG_CONTACT_VIEW)),
				distinctUntilChanged(),
				skip(1),
				filter(() => !!this.organization),
				tap(() => this.loadOrganizationContacts().catch((error) => this.toastrService.danger(error))),
				untilDestroyed(this)
			)
			.subscribe();
	}

	async loadOrganizationData() {
		if (!this.organization) {
			return;
		}
		try {
			await this.loadProjects();
			await this.loadOrganizationContacts();
			await this.loadDepartments();
			await this.getOrganizationTeams();
		} catch (error) {
			this.toastrService.danger(error);
		}
	}

	async loadProjects() {
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;

		const { items = [] } = await this.organizationProjectsService.getAll([], { organizationId, tenantId });
		this.organizationProjects = items;
	}

	/**
	 * Loads the contacts an invitation can name. Reading them takes ORG_CONTACT_VIEW: without it the list stays empty
	 * and no request is made, so the departments and teams after it still load. The API's refusal (the permission was
	 * withdrawn since the role was loaded) leaves the list empty the same way; any other error still fails the load.
	 */
	async loadOrganizationContacts() {
		if (!this.store.hasPermission(PermissionsEnum.ORG_CONTACT_VIEW)) {
			this.organizationContacts = [];
			return;
		}
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;

		try {
			const { items = [] } = await this.organizationContactService.getAll([], { organizationId, tenantId });
			this.organizationContacts = this.store.hasPermission(PermissionsEnum.ORG_CONTACT_VIEW) ? items : [];
		} catch (error) {
			if ((error as { status?: number })?.status !== HttpStatusCode.Forbidden) {
				throw error;
			}
			this.organizationContacts = [];
		}
	}

	async loadDepartments() {
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;

		const { items = [] } = await this.organizationDepartmentsService.getAll([], { organizationId, tenantId });
		this.organizationDepartments = items;
	}

	async getOrganizationTeams() {
		if (!this.organization) {
			return;
		}
		const { tenantId } = this.store.user;
		const { id: organizationId } = this.organization;

		const { items = [] } = await this.organizationTeamsService.getAll([], { organizationId, tenantId });
		this.organizationTeams = items;
	}

	closeDialog(savedInvites: IInvite[] = []) {
		this.dialogRef.close(savedInvites);
	}

	async add() {
		try {
			const { items, total, ignored } = await this.emailInviteForm.saveInvites();

			if (ignored > 0) {
				this.toastrService.warning('INVITE_PAGE.IGNORED', {
					total,
					ignored
				});
			} else {
				this.toastrService.success('INVITE_PAGE.SENT', {
					total
				});
			}
			this.closeDialog(items);
		} catch (error) {
			this.toastrService.danger(error);
		}
	}
}
