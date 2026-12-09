import { CanActivate, HttpStatus, Injectable } from '@nestjs/common';
import { RolesEnum } from '@gauzy/contracts';
import {
	ApiErrorCode,
	ApiException,
	mayWriteGlobalSettings,
	OPERATOR_USER_IDS_ENV,
	operatorUserIds,
	RequestContext,
	TenantSettingService
} from '@gauzy/core';

type CountTenants = () => Promise<number>;

function operatorRequired(): ApiException {
	return new ApiException(
		HttpStatus.FORBIDDEN,
		ApiErrorCode.ADMIN_OPERATOR_REQUIRED,
		'Only the operator of this installation may use this page.'
	);
}

function operatorNotNamed(): ApiException {
	return new ApiException(
		HttpStatus.FORBIDDEN,
		ApiErrorCode.ADMIN_OPERATOR_NOT_NAMED,
		`This installation has more than one tenant and names no operator: set ${OPERATOR_USER_IDS_ENV} to the user ids of its operators.`
	);
}

/**
 * Whether the installation says who operates it: a list of operators, or a single tenant whose super admin does.
 *
 * @param countTenants Reads how many tenants the installation has; read only when no list is set.
 */
async function isOperatorNamed(countTenants: CountTenants): Promise<boolean> {
	if (operatorUserIds() !== null) {
		return true;
	}
	const tenants = await countTenants();
	return tenants === 1;
}

/**
 * Lets through only the operator of the installation, by the rule the installation-wide settings already follow
 * (`global-setting-writer.ts`): a super admin listed in `EVER_OPERATOR_USER_IDS`, or, while no list is set, the
 * super admin of an installation with exactly one tenant. With more than one tenant and no list nobody operates the
 * installation, and every installation route refuses everyone, saying the list is missing.
 *
 * It comes after the permission guard on every installation route: the permission alone is not enough, because the
 * super admin of every tenant holds it.
 */
@Injectable()
export class InstallationOperatorGuard implements CanActivate {
	constructor(private readonly tenantSettingService: TenantSettingService) {}

	/**
	 * @throws ApiException 403 `ADMIN_OPERATOR_REQUIRED` for anyone else, or `ADMIN_OPERATOR_NOT_NAMED` when the
	 * installation names no operator.
	 */
	async canActivate(): Promise<boolean> {
		const isSuperAdmin = RequestContext.hasRole(RolesEnum.SUPER_ADMIN);
		if (!isSuperAdmin) {
			throw operatorRequired();
		}
		const countTenants: CountTenants = () => this.tenantSettingService.countTenants();
		const operates = await mayWriteGlobalSettings(RequestContext.currentUserId(), countTenants);
		if (operates) {
			return true;
		}
		const named = await isOperatorNamed(countTenants);
		if (named) {
			throw operatorRequired();
		}
		throw operatorNotNamed();
	}
}
