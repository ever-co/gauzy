import { UntypedFormBuilder } from '@angular/forms';
import { GoalLevelEnum } from '@gauzy/contracts';
import { Subject } from 'rxjs';

jest.mock('@gauzy/ui-core/core', () => ({
	GoalSettingsService: class {},
	OrganizationTeamsService: class {},
	Store: class {}
}));

jest.mock('../../goal-settings/edit-time-frame/edit-time-frame.component', () => ({
	EditTimeFrameComponent: class {}
}));

import { EditObjectiveComponent } from './edit-objective.component';

describe('EditObjectiveComponent', () => {
	const createComponent = () => {
		const dialogRef = { close: jest.fn() };
		const store = {
			selectedOrganization$: new Subject(),
			user$: new Subject(),
			user: { tenantId: 'tenant-1' }
		};
		const organizationTeamsService = {
			getAll: jest.fn().mockResolvedValue({ items: [] })
		};
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(EditObjectiveComponent.prototype);
		Object.assign(component, {
			organization: { id: 'org-1', tenantId: 'tenant-1', name: 'Acme' },
			form: EditObjectiveComponent.buildForm(new UntypedFormBuilder()),
			dialogRef,
			store,
			organizationTeamsService,
			hideOrg: false,
			goalLevelEnum: GoalLevelEnum
		});
		return { component, dialogRef, organizationTeamsService };
	};

	describe('saveObjective', () => {
		it('sets ownerEmployeeId from ownerId for Employee-level objectives', () => {
			const { component, dialogRef } = createComponent();
			component.form.patchValue({
				name: 'Improve onboarding',
				description: 'Reduce ramp-up time',
				level: GoalLevelEnum.EMPLOYEE,
				ownerId: 'emp-42',
				leadId: 'emp-7',
				deadline: 'Q1 2027'
			});

			component.saveObjective();

			expect(dialogRef.close).toHaveBeenCalledTimes(1);
			const payload = dialogRef.close.mock.calls[0][0];
			expect(payload).toEqual({
				organizationId: 'org-1',
				tenantId: 'tenant-1',
				name: 'Improve onboarding',
				description: 'Reduce ramp-up time',
				level: GoalLevelEnum.EMPLOYEE,
				leadId: 'emp-7',
				deadline: 'Q1 2027',
				ownerEmployeeId: 'emp-42',
				ownerTeamId: null
			});
			expect(payload).not.toHaveProperty('ownerId');
			expect(payload).not.toHaveProperty('owner');
		});

		it('sets ownerTeamId from ownerId for Team-level objectives', () => {
			const { component, dialogRef } = createComponent();
			component.form.patchValue({
				name: 'Ship v2',
				description: '',
				level: GoalLevelEnum.TEAM,
				ownerId: 'team-9',
				leadId: null,
				deadline: 'Q2 2027'
			});

			component.saveObjective();

			expect(dialogRef.close).toHaveBeenCalledTimes(1);
			const payload = dialogRef.close.mock.calls[0][0];
			expect(payload).toEqual({
				organizationId: 'org-1',
				tenantId: 'tenant-1',
				name: 'Ship v2',
				description: '',
				level: GoalLevelEnum.TEAM,
				leadId: null,
				deadline: 'Q2 2027',
				ownerEmployeeId: null,
				ownerTeamId: 'team-9'
			});
			expect(payload).not.toHaveProperty('ownerId');
			expect(payload).not.toHaveProperty('owner');
		});

		it('clears ownerEmployeeId and ownerTeamId for Organization-level objectives', () => {
			const { component, dialogRef } = createComponent();
			component.form.patchValue({
				name: 'Grow revenue',
				description: '',
				level: GoalLevelEnum.ORGANIZATION,
				ownerId: 'org-1',
				leadId: null,
				deadline: 'Q4 2027'
			});

			component.saveObjective();

			expect(dialogRef.close).toHaveBeenCalledTimes(1);
			const payload = dialogRef.close.mock.calls[0][0];
			expect(payload).toEqual({
				organizationId: 'org-1',
				tenantId: 'tenant-1',
				name: 'Grow revenue',
				description: '',
				level: GoalLevelEnum.ORGANIZATION,
				leadId: null,
				deadline: 'Q4 2027',
				ownerEmployeeId: null,
				ownerTeamId: null
			});
			expect(payload).not.toHaveProperty('organization');
			expect(payload).not.toHaveProperty('ownerId');
		});

		it('does not close the dialog when the form is invalid', () => {
			const { component, dialogRef } = createComponent();
			component.form.patchValue({
				name: '',
				level: GoalLevelEnum.EMPLOYEE,
				ownerId: null,
				deadline: ''
			});

			component.saveObjective();

			expect(dialogRef.close).not.toHaveBeenCalled();
		});

		it('does not close the dialog when hideOrg is true and level is Organization', () => {
			const { component, dialogRef } = createComponent();
			component.hideOrg = true;
			component.form.patchValue({
				name: 'Grow revenue',
				level: GoalLevelEnum.ORGANIZATION,
				ownerId: 'org-1',
				deadline: 'Q4 2027'
			});

			component.saveObjective();

			expect(dialogRef.close).not.toHaveBeenCalled();
		});
	});

	describe('isSaveDisabled', () => {
		it('enables save for valid Employee, Team, and Organization objectives when hideOrg is false', () => {
			const { component } = createComponent();
			component.hideOrg = false;

			for (const [level, ownerId] of [
				[GoalLevelEnum.ORGANIZATION, 'org-1'],
				[GoalLevelEnum.EMPLOYEE, 'emp-42'],
				[GoalLevelEnum.TEAM, 'team-9']
			] as const) {
				component.form.patchValue({
					name: 'Objective',
					level,
					ownerId,
					deadline: 'Q1 2027'
				});
				expect(component.isSaveDisabled).toBe(false);
			}
		});

		it('disables save for Organization level when hideOrg is true, but enables Employee and Team levels', () => {
			const { component } = createComponent();
			component.hideOrg = true;

			component.form.patchValue({
				name: 'Objective',
				level: GoalLevelEnum.ORGANIZATION,
				ownerId: 'org-1',
				deadline: 'Q1 2027'
			});
			expect(component.isSaveDisabled).toBe(true);

			component.form.patchValue({
				level: GoalLevelEnum.EMPLOYEE,
				ownerId: 'emp-42'
			});
			expect(component.isSaveDisabled).toBe(false);

			component.form.patchValue({
				level: GoalLevelEnum.TEAM,
				ownerId: 'team-9'
			});
			expect(component.isSaveDisabled).toBe(false);
		});

		it('disables save when the form is invalid', () => {
			const { component } = createComponent();
			component.hideOrg = false;
			component.form.patchValue({
				name: '',
				level: GoalLevelEnum.EMPLOYEE,
				ownerId: 'emp-42',
				deadline: 'Q1 2027'
			});
			expect(component.isSaveDisabled).toBe(true);
		});
	});

	describe('level changes and edit initialization', () => {
		it('clears ownerId and disables save when level changes from Organization to Employee or Team', () => {
			const { component } = createComponent();
			component.ngOnInit();
			component.form.patchValue({
				name: 'Objective',
				level: GoalLevelEnum.ORGANIZATION,
				ownerId: 'org-1',
				deadline: 'Q1 2027'
			});
			expect(component.isSaveDisabled).toBe(false);

			component.form.controls['level'].setValue(GoalLevelEnum.EMPLOYEE);
			expect(component.form.value.ownerId).toBeNull();
			expect(component.isSaveDisabled).toBe(true);

			component.form.controls['ownerId'].setValue('emp-42');
			expect(component.isSaveDisabled).toBe(false);

			component.form.controls['level'].setValue(GoalLevelEnum.TEAM);
			expect(component.form.value.ownerId).toBeNull();
			expect(component.isSaveDisabled).toBe(true);

			component.ngOnDestroy();
		});

		it('preserves ownerId during patchValueAndValidity when editing an Employee or Team objective, then clears on level change', () => {
			const { component } = createComponent();
			component.ngOnInit();
			component.data = {
				name: 'Existing objective',
				description: 'Details',
				level: GoalLevelEnum.EMPLOYEE,
				ownerEmployee: { id: 'emp-42' },
				lead: { id: 'emp-7' },
				deadline: 'Q1 2027',
				organization: { id: 'org-1' }
			};

			component.patchValueAndValidity();

			expect(component.form.value.level).toBe(GoalLevelEnum.EMPLOYEE);
			expect(component.form.value.ownerId).toBe('emp-42');
			expect(component.isSaveDisabled).toBe(false);

			component.form.controls['level'].setValue(GoalLevelEnum.TEAM);
			expect(component.form.value.ownerId).toBeNull();
			expect(component.isSaveDisabled).toBe(true);

			component.ngOnDestroy();
		});
	});
});
