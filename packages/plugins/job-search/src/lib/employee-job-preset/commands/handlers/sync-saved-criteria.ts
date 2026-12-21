import { BadGatewayException } from '@nestjs/common';
import type { IEmployee } from '@gauzy/contracts';
import type { GauzyAIService } from '@gauzy/plugin-integration-ai';
import type { TypeOrmEmployeeUpworkJobsSearchCriterionRepository } from '../../repository/type-orm-employee-upwork-jobs-search-criterion.repository';

/**
 * Called after local persistence. Never ask the client to replay a create if only the optional
 * remote copy failed. The loader re-reads all active presets after the remote revision is known.
 */
export async function syncSavedCriteria(
	service: GauzyAIService,
	employee: IEmployee,
	repository: TypeOrmEmployeeUpworkJobsSearchCriterionRepository,
	allowEmpty = false
): Promise<void> {
	try {
		const confirmation = await service.replaceEmployeeSearchCriteria(employee, async () => {
			if (!employee.id || !employee.tenantId || !employee.organizationId)
				throw new Error('Missing employee scope.');
			const rows = await repository.find({
				where: {
					employeeId: employee.id,
					tenantId: employee.tenantId,
					organizationId: employee.organizationId,
					isActive: true,
					isArchived: false
				},
				relations: { category: true, occupation: true },
				order: { id: 'ASC' }
			});
			if (!allowEmpty && !rows.length) throw new Error('Missing saved criteria.');
			return rows;
		});
		if (confirmation === true || confirmation === 'disabled') return;
	} catch {
		// Network and database errors can contain credentials and employee input.
	}
	throw new BadGatewayException({
		statusCode: 502,
		code: 'CRITERIA_SYNC_UNCONFIRMED',
		savedLocally: true,
		message: 'Saved locally. Gauzy AI synchronization was not confirmed. Refresh before making another change.'
	});
}
