import {
	IRequestApproval,
	IRequestApprovalActor,
	IRequestApprovalRouter,
	RequestApprovalStatusTypesEnum,
	RolesEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import type { MultiOrmEntityManager } from '../core/entities/subscribers/entity-event-subscriber.types';

/**
 * The request-approval router (`REQUEST_APPROVAL_ROUTER`) as core calls it: every call runs on the decision's open
 * transaction, handed over as the ORM entity manager that transaction runs on.
 */
export type CoreRequestApprovalRouter = IRequestApprovalRouter<MultiOrmEntityManager>;

/**
 * The signed-in caller, as the router is told who decides.
 */
export function currentRequestApprovalActor(): IRequestApprovalActor {
	const user = RequestContext.currentUser();
	return {
		userId: user?.id ?? null,
		employeeId: user?.employeeId ?? null,
		isTenantAdmin: RequestContext.hasRoles([RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN])
	};
}

/**
 * Tells the bound router that a request approval was decided outside its own answer (a record's own approve or deny
 * route, a platform flow settling its own requests), on the decision's transaction, once the request's new status is
 * written. Nothing happens when no router is bound.
 *
 * @param router The bound router, if any.
 * @param request The request, with the status it was given.
 * @param status The status it was given.
 * @param transaction The decision's transaction.
 */
export async function notifyRequestApprovalSettledOutside(
	router: CoreRequestApprovalRouter | null | undefined,
	request: IRequestApproval,
	status: RequestApprovalStatusTypesEnum,
	transaction: MultiOrmEntityManager
): Promise<void> {
	if (!router) {
		return;
	}
	await router.onSettledOutside(request, status, currentRequestApprovalActor(), transaction);
}
