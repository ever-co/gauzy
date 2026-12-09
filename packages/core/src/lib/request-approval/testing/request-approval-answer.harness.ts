import {
	ApprovalPolicyTypesStringEnum,
	PermissionsEnum,
	RequestApprovalStatusTypesEnum,
	RolesEnum,
	StatusTypesEnum
} from '@gauzy/contracts';
import { RequestContext } from '../../core/context';
import type { MultiOrmEntityManager } from '../../core/entities/subscribers/entity-event-subscriber.types';
import { RequestApprovalStatusCommand } from '../commands/request-approval.status.command';
import { RequestApprovalStatusHandler } from '../commands/handlers/request-approval.status.handler';
import { CoreRequestApprovalRouter } from '../request-approval.router';
import { IRequestApprovalAnswerTransaction, RequestApprovalService } from '../request-approval.service';

/**
 * A request approval answered over a store that keeps what a database keeps: the writes of one transaction are
 * committed together when its body returns, and dropped when it throws. The real service and handler run over it, so
 * `store.commits` is what a database would hold, in the order it was written.
 */

export const TENANT = 'tenant-a';
export const ORGANIZATION = 'organization-a';
export const OTHER_ORGANIZATION = 'organization-b';

export interface IFixtureUser {
	id: string;
	employeeId: string | null;
	role: RolesEnum;
	permissions: PermissionsEnum[];
}

/** An employee named on the request as its approver. */
export const MARIE: IFixtureUser = {
	id: 'user-marie',
	employeeId: 'employee-marie',
	role: RolesEnum.EMPLOYEE,
	permissions: [PermissionsEnum.REQUEST_APPROVAL_EDIT]
};

/** A second approver of the same request. */
export const PAUL: IFixtureUser = {
	id: 'user-paul',
	employeeId: 'employee-paul',
	role: RolesEnum.EMPLOYEE,
	permissions: [PermissionsEnum.REQUEST_APPROVAL_EDIT]
};

/** A tenant administrator holding the time-off and equipment decision grants. */
export const ADMIN: IFixtureUser = {
	id: 'user-admin',
	employeeId: null,
	role: RolesEnum.ADMIN,
	permissions: [
		PermissionsEnum.REQUEST_APPROVAL_EDIT,
		PermissionsEnum.TIME_OFF_EDIT,
		PermissionsEnum.EQUIPMENT_APPROVE_REQUEST
	]
};

/** Signs a fixture user in for the request. */
export function asUser(user: IFixtureUser): void {
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
		id: user.id,
		tenantId: TENANT,
		employeeId: user.employeeId,
		lastOrganizationId: ORGANIZATION,
		role: { name: user.role },
		permissions: user.permissions
	} as never);
}

export type Row = Record<string, any>;

export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** A request approval about a time-off request, open, needing one approval. */
export function timeOffApprovalRow(overrides: Row = {}): Row {
	return {
		id: 'approval-1',
		tenantId: TENANT,
		organizationId: ORGANIZATION,
		name: 'Leave of Marie',
		status: RequestApprovalStatusTypesEnum.REQUESTED,
		min_count: 1,
		createdByUserId: 'user-requester',
		requestType: ApprovalPolicyTypesStringEnum.TIME_OFF,
		requestId: 'time-off-1',
		employeeApprovals: [],
		teamApprovals: [],
		...overrides
	};
}

/** An approver's employee slot on a request, still open. */
export const slotOf = (user: IFixtureUser): Row => ({
	id: `slot-${user.id}`,
	employeeId: user.employeeId,
	status: RequestApprovalStatusTypesEnum.REQUESTED
});

/**
 * The transaction's own ORM entity manager, as the router and the settlers are handed it: what is written through it
 * commits with the transaction.
 */
export class FakeTransactionManager {
	readonly pending: string[] = [];

	write(entry: string): void {
		this.pending.push(entry);
	}

	/** The manager as the router and the settlers are typed to receive it. */
	asManager(): MultiOrmEntityManager {
		return this as unknown as MultiOrmEntityManager;
	}
}

/** Reads the fake manager back out of what the router or a settler was handed. */
export function fakeManagerOf(manager: MultiOrmEntityManager): FakeTransactionManager {
	return manager as unknown as FakeTransactionManager;
}

/** What the store holds: the request, its slots, the documents it may be about, and every write committed. */
export interface IAnswerStore {
	request: Row;
	documents: Record<'time-off' | 'equipment-sharing', Row | null>;
	commits: string[];
	/** The managers of the transactions opened, in order. */
	managers: FakeTransactionManager[];
}

/** The service, over the store's transactions. */
export class StoreRequestApprovalService extends RequestApprovalService {
	constructor(
		readonly store: IAnswerStore,
		router?: CoreRequestApprovalRouter
	) {
		super(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			undefined,
			undefined,
			undefined,
			router
		);
	}

	protected async answerTransaction<R>(
		work: (transaction: IRequestApprovalAnswerTransaction, manager: MultiOrmEntityManager) => Promise<R>
	): Promise<R> {
		const manager = new FakeTransactionManager();
		this.store.managers.push(manager);
		const result = await work(this.statementsOn(manager), manager.asManager());
		this.store.commits.push(...manager.pending);
		return result;
	}

	/** The statements on a transaction the caller holds open: its writes commit when the caller's transaction does. */
	protected answerTransactionOn(manager: MultiOrmEntityManager): IRequestApprovalAnswerTransaction {
		return this.statementsOn(fakeManagerOf(manager));
	}

	/** The answer's statements, each write held on the transaction's manager until it commits. */
	statementsOn(manager: FakeTransactionManager): IRequestApprovalAnswerTransaction {
		const store = this.store;
		return {
			lockRequest: async (id, tenantId) => {
				// The request row alone: its slots are read after the lock.
				const request = copy(store.request);
				delete request['employeeApprovals'];
				delete request['teamApprovals'];
				const isStoredRequest = id === request['id'] && tenantId === request['tenantId'];
				if (!isStoredRequest) {
					return null;
				}
				return request as never;
			},
			readSlots: async () => ({
				employeeApprovals: copy(store.request['employeeApprovals']),
				teamApprovals: copy(store.request['teamApprovals'])
			}),
			readApproverTeams: async () => [],
			readLinkedDocumentRequesters: async () => ({ userIds: [], employeeIds: [] }),
			writeSlots: async (kind, ids, _tenantId, status) => {
				manager.write(`slot:${kind}:${ids.join(',')}:${status}`);
			},
			writeRequestStatus: async (id, _tenantId, status) => {
				manager.write(`request:${id}:${status}`);
			},
			readLinkedDocument: async (kind, id) => {
				const document = store.documents[kind];
				if (document?.['id'] !== id) {
					return null;
				}
				return copy(document) as never;
			},
			moveTimeOff: async (id, _tenantId, status) => {
				const leave = store.documents['time-off'];
				const isOpenLeave = leave?.['id'] === id && leave['status'] === StatusTypesEnum.REQUESTED;
				if (!isOpenLeave) {
					return 0;
				}
				manager.write(`time-off:${id}:${status}`);
				return 1;
			},
			moveEquipmentSharing: async (id, _tenantId, status) => {
				manager.write(`equipment-sharing:${id}:${status}`);
			}
		};
	}
}

/**
 * The store over one request approval and the documents it may be about, the service over it, and the answer the
 * `RequestApprovalStatusCommand` handler gives (`PUT /request-approval/approval|refuse/:id` and the GraphQL mutations
 * dispatch it).
 *
 * @param request The stored request, with its slots.
 * @param router The bound router, if any.
 */
export function answerHarness(request: Row, router?: CoreRequestApprovalRouter) {
	const store: IAnswerStore = {
		request: copy(request),
		documents: {
			'time-off': { id: 'time-off-1', organizationId: ORGANIZATION, status: StatusTypesEnum.REQUESTED },
			'equipment-sharing': {
				id: 'sharing-1',
				organizationId: ORGANIZATION,
				status: RequestApprovalStatusTypesEnum.REQUESTED
			}
		},
		commits: [],
		managers: []
	};
	const service = new StoreRequestApprovalService(store, router);
	// The caller's scoped read: what decides whether the request is theirs to reach at all.
	jest.spyOn(service, 'findOneByIdString').mockImplementation(async () => copy(store.request) as never);

	const handler = new RequestApprovalStatusHandler(service);
	const answer = (status: RequestApprovalStatusTypesEnum) =>
		handler.execute(new RequestApprovalStatusCommand(store.request['id'], status));

	return { store, service, answer };
}
