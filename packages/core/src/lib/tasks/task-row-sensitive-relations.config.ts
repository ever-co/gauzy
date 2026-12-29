import { PermissionsEnum } from '@gauzy/contracts';
import { SensitiveRelationConfig } from '../core/decorators/sensitive-relations.decorator';

/**
 * Statuses, priorities, sizes, versions, types and saved views are read by every member of the tenant: they are labels
 * and filters. The project, team, module or sprint such a row belongs to is not, so loading it asks for the permission
 * its own routes ask for.
 */
export const TASK_ROW_SENSITIVE_RELATIONS: SensitiveRelationConfig = {
	project: PermissionsEnum.ORG_PROJECT_VIEW,
	organizationTeam: PermissionsEnum.ORG_TEAM_VIEW,
	projectModule: PermissionsEnum.PROJECT_MODULE_READ,
	organizationSprint: PermissionsEnum.ORG_SPRINT_VIEW
};
