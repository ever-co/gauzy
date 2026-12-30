import { PermissionsEnum } from '@gauzy/contracts';

/**
 * Who reads equipment: the holders of the grants its page asks for, and those who edit it, request it or hand it out,
 * who pick it from the same list.
 */
export const EQUIPMENT_READ_PERMISSIONS: PermissionsEnum[] = [
	PermissionsEnum.ALL_ORG_VIEW,
	PermissionsEnum.ORG_EQUIPMENT_VIEW,
	PermissionsEnum.ORG_EQUIPMENT_EDIT,
	PermissionsEnum.ORG_EQUIPMENT_SHARING_VIEW,
	PermissionsEnum.ORG_EQUIPMENT_SHARING_EDIT,
	PermissionsEnum.EQUIPMENT_MAKE_REQUEST,
	PermissionsEnum.EQUIPMENT_APPROVE_REQUEST
];
