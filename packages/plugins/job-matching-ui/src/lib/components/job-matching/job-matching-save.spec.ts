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
		const reload = jest.fn().mockResolvedValue([saved]);
		const toast = { warning: jest.fn(), error: jest.fn(), success: jest.fn() };
		const component: JobMatchingComponent = Object.assign(Object.create(JobMatchingComponent.prototype), {
			organization: { tenantId: 'tenant', id: 'org' },
			selectedEmployeeId: 'employee',
			criterions: [draft],
			pendingCriteria: new Map(),
			savingCriteria: new Set(),
			criteriaRead: 0,
			_jobPresetService: { createEmployeeCriterion: create, getEmployeeCriterions: reload },
			_toastrService: toast
		});
		return { component, create, reload, toast, draft };
	}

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
		create.mockReset().mockRejectedValueOnce({ error: { savedLocally: false } }).mockResolvedValue(saved);
		await component.saveCriterion(draft);
		expect(toast.error).toHaveBeenCalledWith('TOASTR.MESSAGE.JOB_MATCHING_ERROR');
		expect(toast.warning).not.toHaveBeenCalled();
		expect(reload).not.toHaveBeenCalled();
		await component.saveCriterion(draft);
		expect(component.criterions).toEqual([saved]);
	});
});
