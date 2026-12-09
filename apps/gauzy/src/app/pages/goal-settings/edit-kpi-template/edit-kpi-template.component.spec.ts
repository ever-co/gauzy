import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UntypedFormBuilder } from '@angular/forms';
import { NbDialogRef } from '@nebular/theme';
import { GoalTemplatesService, Store, ToastrService } from '@gauzy/ui-core/core';
import { EditKpiTemplateComponent } from './edit-kpi-template.component';

describe('EditKpiTemplateComponent', () => {
	const build = () => {
		const service = { createGoalKpiTemplate: jest.fn(async () => ({})) };
		const dialogRef = { close: jest.fn() };
		const toastr = { success: jest.fn(), danger: jest.fn() };
		TestBed.configureTestingModule({
			providers: [
				{ provide: UntypedFormBuilder, useValue: new UntypedFormBuilder() },
				{ provide: NbDialogRef, useValue: dialogRef },
				{ provide: GoalTemplatesService, useValue: service },
				{ provide: Store, useValue: { selectedOrganization: { id: 'org-1', tenantId: 'tenant-1' } } },
				{ provide: ToastrService, useValue: toastr },
				{ provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn() } }
			]
		});
		const component = TestBed.runInInjectionContext(() => new EditKpiTemplateComponent());
		component.ngOnInit();
		component.form.patchValue({ name: 'Speed' });
		return { component, service, dialogRef, toastr };
	};

	it('is not dismissed while saving, and closes once saved', async () => {
		const { component, service, dialogRef } = build();
		service.createGoalKpiTemplate.mockImplementationOnce(async () => {
			expect(component.saving()).toBe(true);
			component.close();
			return {};
		});

		await component.save();

		expect(dialogRef.close.mock.calls).toEqual([[true]]);
	});

	it('can be changed and dismissed again after a refused save', async () => {
		const { component, service, dialogRef, toastr } = build();
		service.createGoalKpiTemplate.mockRejectedValueOnce(new Error('no'));

		await component.save();

		expect(toastr.danger).toHaveBeenCalledTimes(1);
		expect(component.saving()).toBe(false);
		component.close();
		expect(dialogRef.close.mock.calls).toEqual([[false]]);
	});
});
