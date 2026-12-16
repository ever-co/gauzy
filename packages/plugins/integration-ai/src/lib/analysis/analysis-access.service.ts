import { Injectable } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import {
	ConnectionEntityManager,
	Employee,
	Organization,
	Role,
	RolePermission,
	Tenant,
	User,
	UserOrganization
} from '@gauzy/core';
import type { LiveAccess } from './analysis-broker';
import { type Purpose, type Scope, sha } from './analysis-wire';

export const PURPOSE_PERMISSION = {
	proposal: PermissionsEnum.ORG_JOB_SEARCH,
	screening: PermissionsEnum.ORG_JOB_SEARCH,
	score: PermissionsEnum.ORG_JOB_MATCHING_VIEW,
	image: PermissionsEnum.TIME_TRACKER
} as const;

@Injectable()
export class AnalysisAccess implements LiveAccess {
	constructor(private readonly manager: ConnectionEntityManager) {}

	/** A single fresh snapshot, including for callbacks where there is no user session. */
	async load(scope: Scope, purpose: Purpose) {
		const { tenant, org, actor, employee } = scope;
		const query = this.manager
			.getRepository(Employee)
			.createQueryBuilder('staff')
			.innerJoin(Tenant, 'account', 'account.id = staff.tenantId')
			.innerJoin(Organization, 'company', 'company.id = staff.organizationId AND company.tenantId = account.id')
			.innerJoin(User, 'person', 'person.id = staff.userId AND person.tenantId = account.id')
			.innerJoin(
				UserOrganization,
				'membership',
				'membership.userId = person.id AND membership.organizationId = company.id AND membership.tenantId = account.id'
			)
			.innerJoin(Role, 'assigned', 'assigned.id = person.roleId AND assigned.tenantId = account.id')
			.innerJoin(
				RolePermission,
				'accessRule',
				'accessRule.roleId = assigned.id AND accessRule.tenantId = account.id'
			)
			.select([])
			.where(
				'staff.id = :employee AND staff.userId = :actor AND staff.tenantId = :tenant AND staff.organizationId = :org',
				{ employee, actor, tenant, org }
			)
			.andWhere(
				'(staff.endWork IS NULL OR staff.endWork > :now) AND (staff.startedWorkOn IS NULL OR staff.startedWorkOn <= :now)',
				{ now: new Date() }
			)
			.andWhere('accessRule.permission = :permission AND accessRule.enabled = :active', {
				permission: PURPOSE_PERMISSION[purpose],
				active: true
			});
		const dialect = this.manager.rawConnection.options.type;
		const coarse = dialect === 'sqlite' || dialect === 'better-sqlite3';
		for (const alias of ['staff', 'account', 'company', 'person', 'membership', 'assigned', 'accessRule']) {
			query
				.andWhere(
					alias +
						'.isActive = :active AND ' +
						alias +
						'.isArchived = :archived AND ' +
						alias +
						'.deletedAt IS NULL',
					{ archived: false }
				)
				.addSelect(alias + '.id', alias + '_id')
				.addSelect(alias + '.updatedAt', alias + '_version');
			// SQLite writes CURRENT_TIMESTAMP at second precision. A grant must never start
			// in a tick in which any of its access rows could still change to the same timestamp.
			if (coarse) query.andWhere("strftime('%s', " + alias + ".updatedAt) < strftime('%s', 'now')");
		}
		if (purpose !== 'image')
			query.andWhere('staff.isJobSearchActive = :active').addSelect('staff.short_description', 'profile');
		const rows = await query.limit(2).getRawMany<Record<string, string>>();
		if (rows.length !== 1) return null;
		return { profile: rows[0].profile, version: sha(rows[0]) };
	}
}
