import { inject, Injectable } from '@angular/core';
import { IEmployee, IOrganization } from '@gauzy/contracts';
import { JobService, ToastrService } from '@gauzy/ui-core/core';

@Injectable()
export class JobSearchStoreService {
	private readonly _jobService = inject(JobService);
	private readonly _toastrService = inject(ToastrService);

	/**
	 * Updates the job search availability status of an employee within the organization.
	 *
	 * @param organization - The current organization context.
	 * @param employee - The employee object to update.
	 * @param isJobSearchActive - A boolean flag indicating whether the job search is active.
	 * @returns {Promise<void>} - A Promise resolving to void.
	 */
	async updateJobSearchAvailability(
		organization: IOrganization | undefined,
		employee: IEmployee,
		isJobSearchActive: boolean
	): Promise<void> {
		try {
			if (!organization) {
				console.warn('No organization provided to update job search availability.');
				return;
			}

			const { id: organizationId, tenantId } = organization;

			const receipt = await this._jobService.updateJobSearchStatus(employee.id, {
				isJobSearchActive,
				organizationId,
				tenantId
			});

			// Older APIs give no proof of remote state. Never claim a remote worker started or stopped.
			if (!receipt || receipt.affected === 0) {
				this._toastrService.danger('TOASTR.MESSAGE.EMPLOYEE_JOB_UPDATE_UNCONFIRMED');
				return;
			}
			if (receipt.gauzyAISync !== 'skipped') {
				this._toastrService.warning('TOASTR.MESSAGE.EMPLOYEE_JOB_REMOTE_UNCONFIRMED');
				return;
			}
			this._toastrService.warning(
				isJobSearchActive
					? 'TOASTR.MESSAGE.EMPLOYEE_JOB_LOCAL_ACTIVE'
					: 'TOASTR.MESSAGE.EMPLOYEE_JOB_LOCAL_INACTIVE'
			);
		} catch {
			this._toastrService.danger('TOASTR.MESSAGE.EMPLOYEE_JOB_UPDATE_UNCONFIRMED');
		}
	}
}
