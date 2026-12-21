import { JobSearchStoreService } from './job-search-store.service';

describe('local availability and remote processing', () => {
	function setup() {
		const update = jest.fn();
		const toast = { warning: jest.fn(), danger: jest.fn(), success: jest.fn() };
		const store: JobSearchStoreService = Object.assign(Object.create(JobSearchStoreService.prototype), {
			_jobService: { updateJobSearchStatus: update },
			_toastrService: toast
		});
		const run = (active: boolean) =>
			store.updateJobSearchAvailability(
				{ id: 'org', tenantId: 'tenant' } as never,
				{ id: 'staff' } as never,
				active
			);
		return { run, toast, update };
	}

	it.each([true, false])('makes a skipped remote update explicit for local status %s', async (active) => {
		const { run, toast, update } = setup();
		update.mockResolvedValue({ affected: 1, gauzyAISync: 'skipped' });
		await run(active);
		expect(toast.warning).toHaveBeenCalledWith(
			active ? 'TOASTR.MESSAGE.EMPLOYEE_JOB_LOCAL_ACTIVE' : 'TOASTR.MESSAGE.EMPLOYEE_JOB_LOCAL_INACTIVE'
		);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('does not confirm a remote stop after an older API reply', async () => {
		const { run, toast, update } = setup();
		update.mockResolvedValue({ affected: 1 });
		await run(false);
		expect(toast.warning).toHaveBeenCalledWith('TOASTR.MESSAGE.EMPLOYEE_JOB_REMOTE_UNCONFIRMED');
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('does not surface upstream credentials, empty replies or zero affected rows as success', async () => {
		const { run, toast, update } = setup();
		update
			.mockRejectedValueOnce(new Error('private-credential'))
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ affected: 0 });
		await run(false);
		await run(false);
		await run(false);
		expect(toast.danger).toHaveBeenCalledTimes(3);
		expect(JSON.stringify(toast.danger.mock.calls)).not.toContain('private-credential');
		expect(toast.warning).not.toHaveBeenCalled();
		expect(toast.success).not.toHaveBeenCalled();
	});
});
