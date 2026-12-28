import type { Knex } from 'knex';
import type { IOrganizationBoundary } from '@gauzy/core';

/**
 * The MikroORM (knex) query listing a tenant's job presets, optionally narrowed to an organization, a name
 * search and an employee.
 *
 * - Soft-deleted presets are left out: raw knex skips MikroORM's soft-delete filter, so a deleted preset
 *   was still listed (the TypeORM branch leaves them out).
 * - The name search is a case-insensitive `LIKE` on the lowered name: `ILIKE` exists on PostgreSQL only,
 *   so searching failed on MySQL and SQLite.
 * - `boundary` is the organization the caller is confined to, applied whether or not the request names one: raw knex
 *   skips the scope of the CRUD base as well.
 * - The employees are joined through the relation's pivot table, `employee_job_preset` (the query named a
 *   `job_preset_employee` table that does not exist, so the list failed).
 */
export function jobPresetListQuery(
	knex: Knex,
	{
		tenantId,
		organizationId,
		search,
		employeeId,
		boundary
	}: {
		tenantId: string;
		organizationId?: string;
		search?: string;
		employeeId?: string;
		boundary?: IOrganizationBoundary | null;
	}
): Knex.QueryBuilder {
	let qb = knex('job_preset')
		.leftJoin('employee_job_preset', 'job_preset.id', 'employee_job_preset.jobPresetId')
		.where('job_preset.tenantId', tenantId)
		.whereNull('job_preset.deletedAt');

	if (boundary) {
		qb = qb.andWhere((within) =>
			within
				.where('job_preset.organizationId', boundary.organizationId)
				.orWhereNull('job_preset.organizationId')
		);
	}
	if (organizationId) {
		qb = qb.andWhere('job_preset.organizationId', organizationId);
	}
	if (search) {
		qb = qb.andWhereRaw('LOWER(??) LIKE ?', ['job_preset.name', `%${search.toLowerCase()}%`]);
	}
	if (employeeId) {
		qb = qb.andWhere('employee_job_preset.employeeId', employeeId);
	}

	return qb.select('job_preset.*').orderBy('job_preset.name', 'asc').distinct();
}
