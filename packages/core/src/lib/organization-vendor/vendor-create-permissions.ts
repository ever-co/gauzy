import { PermissionsEnum } from '@gauzy/contracts';

/** Who may add a vendor: editors of the organization, and everyone who may write expenses. Any one is enough. */
export const VENDOR_CREATE_PERMISSIONS = [
	PermissionsEnum.ALL_ORG_EDIT,
	PermissionsEnum.ORG_EXPENSES_EDIT,
	PermissionsEnum.EMPLOYEE_EXPENSES_EDIT
];
