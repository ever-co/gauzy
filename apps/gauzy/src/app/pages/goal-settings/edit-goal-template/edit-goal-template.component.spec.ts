import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { UntypedFormBuilder } from '@angular/forms';
import { NbDialogRef } from '@nebular/theme';
import { KeyResultTypeEnum } from '@gauzy/contracts';
import { GoalTemplatesService, Store, ToastrService } from '@gauzy/ui-core/core';
import { EditGoalTemplateComponent } from './edit-goal-template.component';

/**
 * The dialog saves the template and each of its key results with a request of its own. One of them can fail after
 * others were saved: saving again must send only what is left, never a second copy.
 */
describe('EditGoalTemplateComponent', () => {
	const KPI = { id: 'kpi-1', name: 'Response time', currentValue: 1000, targetValue: 500 };

	const build = async (goalTemplate?: any) => {
		let created = 0;
		const service = {
			getAllGoalKpiTemplates: jest.fn(async () => ({ items: [KPI], total: 1 })),
			createGoalTemplate: jest.fn(async () => ({ id: 'template-1' })),
			updateGoalTemplate: jest.fn(async () => ({})),
			createKeyResultTemplate: jest.fn(async () => ({ id: `kr-${++created}` })),
			updateKeyResultTemplate: jest.fn(async () => ({})),
			deleteKeyResultTemplate: jest.fn(async () => ({}))
		};
		const dialogRef = { close: jest.fn() };
		const toastr = { success: jest.fn(), danger: jest.fn() };
		const store = { selectedOrganization: { id: 'org-1', tenantId: 'tenant-1', currency: 'EUR' } };

		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: UntypedFormBuilder, useValue: new UntypedFormBuilder() },
				{ provide: NbDialogRef, useValue: dialogRef },
				{ provide: GoalTemplatesService, useValue: service },
				{ provide: Store, useValue: store },
				{ provide: ToastrService, useValue: toastr },
				{ provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn() } }
			]
		});
		const component = TestBed.runInInjectionContext(() => new EditGoalTemplateComponent());
		component.goalTemplate = goalTemplate;
		await component.ngOnInit();
		return { component, service, dialogRef, toastr };
	};

	const addKeyResult = (component: EditGoalTemplateComponent, value: Record<string, unknown>) => {
		component.addKeyResult();
		const row = component.keyResultRows[component.keyResultRows.length - 1];
		row.patchValue(value);
		return row;
	};

	it('saves only what is left when a request failed before', async () => {
		const { component, service, dialogRef, toastr } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		addKeyResult(component, { name: 'One' });
		addKeyResult(component, { name: 'Two' });

		service.createKeyResultTemplate.mockResolvedValueOnce({ id: 'kr-1' }).mockRejectedValueOnce(new Error('down'));
		await component.save();

		expect(toastr.danger).toHaveBeenCalledTimes(1);
		expect(dialogRef.close).not.toHaveBeenCalled();

		await component.save();

		expect(service.createGoalTemplate).toHaveBeenCalledTimes(1);
		// One: once. Two: the failed request and its retry.
		expect(service.createKeyResultTemplate.mock.calls.map(([{ name }]: any) => name)).toEqual(['One', 'Two', 'Two']);
		expect(service.updateKeyResultTemplate).not.toHaveBeenCalled();
		expect(dialogRef.close).toHaveBeenCalledWith(true);
	});

	it('has the list read again when it is cancelled after a partial save', async () => {
		const { component, service, dialogRef } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		addKeyResult(component, { name: 'One' });
		service.createKeyResultTemplate.mockRejectedValueOnce(new Error('down'));

		await component.save();
		component.close();

		expect(dialogRef.close).toHaveBeenCalledWith(true);
	});

	it('updates the key results that changed and deletes the ones taken off', async () => {
		const keyResult = (id: string) => ({
			id,
			name: id,
			type: KeyResultTypeEnum.NUMERICAL,
			unit: 'signups',
			initialValue: 0,
			targetValue: 5,
			deadline: 'No Custom Deadline'
		});
		const { component, service } = await build({
			id: 'template-9',
			name: 'Faster app',
			level: 'Team',
			category: 'Sales',
			keyResults: [keyResult('kept'), keyResult('changed'), keyResult('removed')]
		});
		expect(component.numberUnits).toContain('signups');

		const changed = component.keyResultRows[1];
		changed.controls['name'].setValue('renamed');
		changed.controls['name'].markAsDirty();
		component.removeKeyResult(2);
		await component.save();

		expect(service.createGoalTemplate).not.toHaveBeenCalled();
		expect(service.updateGoalTemplate).toHaveBeenCalledWith('template-9', {
			name: 'Faster app',
			level: 'Team',
			category: 'Sales'
		});
		expect(service.updateKeyResultTemplate).toHaveBeenCalledTimes(1);
		expect(service.updateKeyResultTemplate).toHaveBeenCalledWith(
			'changed',
			expect.objectContaining({ name: 'renamed', unit: 'signups' })
		);
		expect(service.deleteKeyResultTemplate.mock.calls).toEqual([['removed']]);
	});

	it('sends a change made while its key result was being saved', async () => {
		const { component, service, dialogRef } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		const row = addKeyResult(component, { name: 'One' });
		service.createKeyResultTemplate.mockImplementationOnce(async () => {
			row.patchValue({ name: 'One, changed' });
			return { id: 'kr-1' };
		});

		await component.save();

		expect(service.createKeyResultTemplate).toHaveBeenCalledTimes(1);
		expect(service.updateKeyResultTemplate.mock.calls).toEqual([
			['kr-1', expect.objectContaining({ name: 'One, changed' })]
		]);
		expect(dialogRef.close).toHaveBeenCalledWith(true);
	});

	it('keeps such a change for the next save when a later request fails', async () => {
		const { component, service } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		const row = addKeyResult(component, { name: 'One' });
		addKeyResult(component, { name: 'Two' });
		service.createKeyResultTemplate
			.mockImplementationOnce(async () => {
				row.patchValue({ name: 'One, changed' });
				return { id: 'kr-1' };
			})
			.mockRejectedValueOnce(new Error('down'));

		await component.save();
		expect(service.updateKeyResultTemplate).not.toHaveBeenCalled();
		await component.save();

		expect(service.updateKeyResultTemplate.mock.calls).toEqual([
			['kr-1', expect.objectContaining({ name: 'One, changed' })]
		]);
	});

	it('neither adds nor removes a key result while saving', async () => {
		const { component, service } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		addKeyResult(component, { name: 'One' });
		addKeyResult(component, { name: 'Two' });
		service.createKeyResultTemplate.mockImplementationOnce(async () => {
			component.removeKeyResult(0);
			component.addKeyResult();
			return { id: 'kr-1' };
		});

		await component.save();

		expect(service.createKeyResultTemplate.mock.calls.map(([{ name }]: any) => name)).toEqual(['One', 'Two']);
		expect(component.saving()).toBe(false);
	});

	it('is not dismissed while saving, and closes once saved', async () => {
		const { component, service, dialogRef } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		service.createGoalTemplate.mockImplementationOnce(async () => {
			component.close();
			return { id: 'template-1' };
		});

		await component.save();

		expect(dialogRef.close.mock.calls).toEqual([[true]]);
	});

	it('asks for values only where they are shown', async () => {
		const { component } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		const row = addKeyResult(component, { name: 'One', targetValue: null });
		expect(component.form.valid).toBe(false);

		row.patchValue({ type: KeyResultTypeEnum.TRUE_OR_FALSE });
		expect(component.form.valid).toBe(true);
		row.patchValue({ type: KeyResultTypeEnum.NUMERICAL });
		expect(component.form.valid).toBe(false);
	});

	it('requires a KPI for a KPI key result only, and starts it with the values of the KPI', async () => {
		const { component } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		const row = addKeyResult(component, { name: 'Speed', type: KeyResultTypeEnum.KPI });
		expect(component.form.valid).toBe(false);

		row.patchValue({ kpiId: KPI.id });
		component.onKpiSelected(row, KPI.id);
		expect(component.form.valid).toBe(true);
		expect(row.value).toEqual(expect.objectContaining({ initialValue: 1000, targetValue: 500 }));

		row.patchValue({ kpiId: null, type: KeyResultTypeEnum.CURRENCY });
		expect(component.form.valid).toBe(true);
		expect(row.value.unit).toBe('EUR');
	});

	it('refuses a unit still being typed, and a value that is not a whole number', async () => {
		const { component } = await build();
		component.form.patchValue({ name: 'Faster app', category: 'Sales' });
		const row = addKeyResult(component, { name: 'One' });
		expect(component.form.valid).toBe(true);

		row.patchValue({ unit: 'create-new' });
		expect(component.form.valid).toBe(false);
		row.patchValue({ unit: 'items', targetValue: 4.5 });
		expect(component.form.valid).toBe(false);
		row.patchValue({ targetValue: -4 });
		expect(component.form.valid).toBe(true);
	});
});
