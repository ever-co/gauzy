import { BadGatewayException } from '@nestjs/common';
import { Equal, IsNull, Or } from 'typeorm';
import type { IEmployee } from '@gauzy/contracts';
import type { GauzyAIService } from '@gauzy/plugin-integration-ai';
import type { TypeOrmEmployeeUpworkJobsSearchCriterionRepository } from '../../repository/type-orm-employee-upwork-jobs-search-criterion.repository';

/**
 * Older copies of tenant-wide presets have no organization. Only use this condition
 * alongside the verified employee ID and tenant ID, never on a preset or organization alone.
 */
export function criterionOrganization(organizationId?: string | null) {
	return organizationId ? Or(Equal(organizationId), IsNull()) : IsNull();
}

/**
 * Called after local persistence. Never ask the client to replay a create if only the optional
 * remote copy failed. The loader re-reads all active presets after the remote revision is known.
 */
export async function syncSavedCriteria(
	service: GauzyAIService,
	employee: IEmployee,
	repository: TypeOrmEmployeeUpworkJobsSearchCriterionRepository,
	allowEmpty = false,
	savedCriterionId?: string
): Promise<void> {
	try {
		const confirmation = await service.replaceEmployeeSearchCriteria(employee, async () => {
			if (!employee.id || !employee.tenantId || !employee.organizationId)
				throw new Error('Missing employee scope.');
			const rows = await repository.find({
				where: {
					employeeId: employee.id,
					tenantId: employee.tenantId,
					organizationId: criterionOrganization(employee.organizationId),
					isActive: true,
					isArchived: false
				},
				relations: { category: true, occupation: true },
				order: { id: 'ASC' }
			});
			if (!allowEmpty && !rows.length) throw new Error('Missing saved criteria.');
			// Project legacy rows for this one transfer. The sender checks each row's
			// tenant, employee, organization and references before issuing the write.
			return rows.map((row) =>
				row.organizationId === null ? { ...row, organizationId: employee.organizationId } : row
			);
		});
		if (confirmation === true || confirmation === 'disabled') return;
	} catch {
		// Network and database errors can contain credentials and employee input.
	}
	throw new BadGatewayException({
		statusCode: 502,
		code: 'CRITERIA_SYNC_UNCONFIRMED',
		savedLocally: true,
		...(savedCriterionId ? { savedCriterionId } : {}),
		message: 'Saved locally. Gauzy AI synchronization was not confirmed. Refresh before making another change.'
	});
}
