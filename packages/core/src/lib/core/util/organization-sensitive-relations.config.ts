import { PermissionsEnum } from '@gauzy/contracts';
import { SensitiveRelationConfig } from '../decorators/sensitive-relations.decorator';

const sharedOrganizationRelations = {
	payments: PermissionsEnum.ORG_PAYMENT_VIEW,
	invoices: PermissionsEnum.ALL_ORG_VIEW,
	deals: PermissionsEnum.VIEW_SALES_PIPELINES,
	invoiceEstimateHistories: PermissionsEnum.ALL_ORG_VIEW,
	accountingTemplates: PermissionsEnum.VIEW_ALL_ACCOUNTING_TEMPLATES,
	employees: {
		_self: PermissionsEnum.ORG_EMPLOYEES_VIEW,
		user: PermissionsEnum.ORG_USERS_VIEW
	},
	featureOrganizations: PermissionsEnum.ALL_ORG_VIEW,
	contact: PermissionsEnum.ORG_CONTACT_VIEW,
	organizationSprints: PermissionsEnum.ORG_SPRINT_VIEW,
	// The admin who acknowledged turning screen capture on (issue #9872): a user row, like `employees.user`.
	screenshotCaptureAcknowledgedByUser: PermissionsEnum.ORG_USERS_VIEW
};

export const ORGANIZATION_SENSITIVE_RELATIONS: SensitiveRelationConfig = {
	...sharedOrganizationRelations,
	organization: {
		_self: null,
		...sharedOrganizationRelations
	}
};
