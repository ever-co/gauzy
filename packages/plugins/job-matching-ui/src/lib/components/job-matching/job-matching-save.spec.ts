import { JobMatchingComponent } from './job-matching.component';

describe('Job matching criterion submission', () => {
	const saved = { id: 'persisted', keyword: 'synthetic' };
	const partial = {
		error: { savedLocally: true, code: 'CRITERIA_SYNC_UNCONFIRMED', savedCriterionId: saved.id }
	};

	// Exercise the actual submission methods without mounting the page or making HTTP requests.
	function setup() {
		const draft = { keyword: saved.keyword };
		const create = jest.fn().mockRejectedValueOnce(partial).mockResolvedValue(saved);
		const remove = jest.fn();
		const preset = jest.fn().mockResolvedValue([{ id: 'preset' }]);
		const reload = jest.fn().mockResolvedValue([saved]);
		const toast = { warning: jest.fn(), error: jest.fn(), success: jest.fn() };
		const component: JobMatchingComponent = Object.assign(Object.create(JobMatchingComponent.prototype), {
			organization: { tenantId: 'tenant', id: 'org' },
			selectedEmployeeId: 'employee',
			criterionForm: { jobPresetId: 'preset' },
			criterions: [draft],
			pendingCriteria: new Map(),
			savingCriteria: new Set(),
			criteriaRead: 0,
			_jobPresetService: {
				saveEmployeePreset: preset,
				createEmployeeCriterion: create,
				getEmployeeCriterions: reload,
				deleteEmployeeCriterion: remove
			},
			_toastrService: toast
		});
		return { component, create, remove, reload, toast, draft, preset };
	}

	it('loads the copied criterion ID after a preset change instead of editing the preset ID', async () => {
		const { component, reload, create, preset } = setup();
		const copy = { ...saved, jobPresetId: 'preset' };
		reload.mockResolvedValueOnce([copy]);
		create.mockReset().mockResolvedValue(copy);
		await component.onPresetSelected({ id: 'preset' });
		expect(preset).toHaveBeenCalledWith(
			expect.objectContaining({ employeeId: 'employee', jobPresetIds: ['preset'] })
		);
		expect(component.criterions).toEqual([copy]);
		await component.saveCriterion(component.criterions[0]);
		expect(create).toHaveBeenCalledWith(
			'employee',
			expect.objectContaining({ id: saved.id, jobPresetId: 'preset' })
		);
	});

	it('does not replay a committed preset replacement after a failed or stale reload', async () => {
		const { component, reload, toast, preset, draft } = setup();
		preset.mockRejectedValueOnce({ error: { savedLocally: true, code: 'CRITERIA_SYNC_UNCONFIRMED' } });
		reload
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce([{ id: 'old', jobPresetId: 'old-preset' }])
			.mockResolvedValueOnce([]);
		await component.updateEmployeePreset();
		await component.updateEmployeePreset();
		expect(component.criterions).toEqual([draft]);
		await component.updateEmployeePreset();
		expect(preset).toHaveBeenCalledTimes(1);
		expect(reload).toHaveBeenCalledTimes(3);
		expect(toast.warning).toHaveBeenCalledWith('TOASTR.MESSAGE.JOB_MATCHING_SAVED_LOCALLY');
		expect(component.criterions[0].id).toBeUndefined();
		expect(component.criterions[0]).not.toBe(draft);
	});

	it('keeps an empty source selection read-only and leaves another employee untouched', async () => {
		const { component, reload, preset } = setup();
		component.criterionForm.jobPresetId = null;
		await component.updateEmployeePreset();
		expect(preset).not.toHaveBeenCalled();
		expect(reload).toHaveBeenCalledTimes(1);
		component.criterionForm.jobPresetId = 'preset';
		preset.mockImplementationOnce(() => {
			component.selectedEmployeeId = 'other';
			component.criterions = [{ id: 'other' }];
			return Promise.resolve([{ id: 'preset' }]);
		});
		await component.updateEmployeePreset();
		expect(component.criterions).toEqual([{ id: 'other' }]);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it('retries only the reload after a committed deletion, including an empty final snapshot', async () => {
		const { component, create, remove, reload, toast } = setup();
		component.criterions = [saved];
		remove.mockRejectedValueOnce({ error: { savedLocally: true, code: 'CRITERIA_SYNC_UNCONFIRMED' } });
		reload.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([saved]).mockResolvedValueOnce([]);
		await component.deleteCriterions(0, saved);
		await component.saveCriterion(saved);
		await component.deleteCriterions(0, saved);
		expect(remove).toHaveBeenCalledTimes(1);
		expect(remove).toHaveBeenCalledWith('employee', saved.id);
		expect(reload).toHaveBeenCalledTimes(3);
		expect(create).not.toHaveBeenCalled();
		expect(toast.warning).toHaveBeenCalledWith('TOASTR.MESSAGE.JOB_MATCHING_DELETED_LOCALLY');
		expect(toast.success).not.toHaveBeenCalled();
		expect(component.criterions).toHaveLength(1);
		expect(component.criterions[0].id).toBeUndefined();
	});

	it('does not remove a new selection when a prior deletion completes', async () => {
		const { component, remove, toast } = setup();
		component.criterions = [saved];
		const other = { id: 'foreign' };
		remove.mockImplementationOnce(() => {
			component.selectedEmployeeId = 'other';
			component.criterions = [other];
			return Promise.resolve({ affected: 1 });
		});
		await component.deleteCriterions(0, saved);
		expect(component.criterions).toEqual([other]);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('retains a failed local deletion and supports a successful retry', async () => {
		const { component, remove, reload, toast } = setup();
		component.criterions = [saved];
		remove.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ affected: 1 });
		await component.deleteCriterions(0, saved);
		expect(component.criterions).toEqual([saved]);
		expect(toast.error).toHaveBeenCalledTimes(1);
		await component.deleteCriterions(0, saved);
		expect(toast.success).toHaveBeenCalledWith('TOASTR.MESSAGE.JOB_MATCHING_DELETED');
		expect(component.criterions[0].id).toBeUndefined();
		expect(reload).not.toHaveBeenCalled();
	});

	it('refreshes after a partial save, ignores double submission and updates only by the persisted ID', async () => {
		const { component, create, reload, toast, draft } = setup();
		await Promise.all([component.saveCriterion(draft), component.saveCriterion(draft)]);
		expect(reload).toHaveBeenCalledWith('employee');
		expect(component.criterions).toEqual([saved]);
		expect(toast.warning).toHaveBeenCalledWith('TOASTR.MESSAGE.JOB_MATCHING_SAVED_LOCALLY');
		expect(toast.error).not.toHaveBeenCalled();
		await component.saveCriterion(draft);
		expect(create).toHaveBeenCalledTimes(1);
		await component.saveCriterion(component.criterions[0]);
		expect(create).toHaveBeenLastCalledWith('employee', expect.objectContaining({ id: saved.id }));
		expect(create).toHaveBeenCalledTimes(2);
	});

	it('retries reads only after a failed or stale reload, until the committed row is present', async () => {
		const { component, create, reload, draft } = setup();
		reload.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([{ id: 'older' }]);
		await component.saveCriterion(draft);
		await component.saveCriterion(draft);
		expect(component.criterions).toEqual([draft]);
		await component.saveCriterion(draft);
		expect(component.criterions).toEqual([saved]);
		expect(create).toHaveBeenCalledTimes(1);
		expect(reload).toHaveBeenCalledTimes(3);
	});

	it('requires persisted rows from an older server without a receipt ID', async () => {
		const { component, create, reload, draft } = setup();
		create.mockReset().mockRejectedValueOnce({ savedLocally: true, code: 'CRITERIA_SYNC_UNCONFIRMED' });
		reload.mockResolvedValueOnce([]);
		await component.saveCriterion(draft);
		expect(component.criterions).toEqual([draft]);
		await component.saveCriterion(draft);
		expect(component.criterions).toEqual([saved]);
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('does not overwrite a different employee selected while awaiting confirmation', async () => {
		const { component, create, reload, draft } = setup();
		const other = { id: 'different' };
		reload.mockImplementationOnce(() => {
			component.selectedEmployeeId = 'another';
			component.criterions = [other];
			return Promise.resolve([saved]);
		});
		await component.saveCriterion(draft);
		expect(component.criterions).toEqual([other]);
		component.selectedEmployeeId = 'employee';
		await component.getEmployeeCriterions();
		expect(component.criterions).toEqual([saved]);
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('keeps an ordinary local failure retryable without claiming a local commit', async () => {
		const { component, create, reload, toast, draft } = setup();
		create
			.mockReset()
			.mockRejectedValueOnce({ error: { savedLocally: false } })
			.mockResolvedValue(saved);
		await component.saveCriterion(draft);
		expect(toast.error).toHaveBeenCalledWith('TOASTR.MESSAGE.JOB_MATCHING_ERROR');
		expect(toast.warning).not.toHaveBeenCalled();
		expect(reload).not.toHaveBeenCalled();
		await component.saveCriterion(draft);
		expect(component.criterions).toEqual([saved]);
	});
});
