// Must stay first: loads the entity graph before the service and the handler pull an entity.
import '../core/entities/internal';

import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
	ApprovalPolicyTypesStringEnum,
	IRequestApprovalRouteResult,
	RequestApprovalStatusTypesEnum,
	StatusTypesEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { CrudService } from '../core/crud/crud.service';
import { RequestApproval } from '../core/entities/internal';
import type { MultiOrmEntityManager } from '../core/entities/subscribers/entity-event-subscriber.types';
import { MultiORMEnum } from '../core/utils';
import { EquipmentSharingStatusCommand } from '../equipment-sharing/commands/equipment-sharing.status.command';
import { EquipmentSharingStatusHandler } from '../equipment-sharing/commands/handlers/equipment-sharing.status.handler';
import {
	EquipmentSharingService,
	IEquipmentSharingDecisionTransaction
} from '../equipment-sharing/equipment-sharing.service';
import { TimeOffStatusCommand } from '../time-off-request/commands/time-off.status.command';
import { TimeOffStatusHandler } from '../time-off-request/commands/handlers/time-off.status.handler';
import { CoreRequestApprovalRouter } from './request-approval.router';
import { RequestApprovalService } from './request-approval.service';
import {
	ADMIN,
	FakeTransactionManager,
	MARIE,
	ORGANIZATION,
	OTHER_ORGANIZATION,
	TENANT,
	Row,
	answerHarness,
	asUser,
	copy,
	fakeManagerOf,
	slotOf,
	timeOffApprovalRow
} from './testing/request-approval-answer.harness';

/**
 * The optional request-approval router (`REQUEST_APPROVAL_ROUTER`): asked on every answer, under the request's row
 * lock and on the answer's transaction. Unbound, or handing the answer back, the answer is recorded exactly as without
 * it; handled, the answer is the router's and the classic flow records nothing.
 */

const { REQUESTED, APPROVED, REFUSED } = RequestApprovalStatusTypesEnum;

/** A router that answers every call as it is told to, and keeps each request as it was handed over. */
function routerAnswering(result: IRequestApprovalRouteResult) {
	const asked: Row[] = [];
	const route = jest.fn(
		async (...args: Parameters<CoreRequestApprovalRouter['route']>): Promise<IRequestApprovalRouteResult> => {
			asked.push(copy(args[0]));
			return result;
		}
	);
	const onSettledOutside = jest.fn<Promise<void>, Parameters<CoreRequestApprovalRouter['onSettledOutside']>>(
		async () => undefined
	);
	const router: CoreRequestApprovalRouter = { route, onSettledOutside };
	return { router, route, onSettledOutside, asked };
}

describe('RequestApprovalService.answer and the request-approval router', () => {
	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
	});
	afterEach(() => jest.restoreAllMocks());

	describe('unbound', () => {
		it('records the answer, moves the leave and writes the request, as without a router', async () => {
			asUser(ADMIN);
			const { store, answer } = answerHarness(timeOffApprovalRow());

			const answered = await answer(APPROVED);

			expect(answered.status).toBe(APPROVED);
			expect(store.commits).toEqual([
				`time-off:time-off-1:${StatusTypesEnum.APPROVED}`,
				`request:approval-1:${APPROVED}`
			]);
		});
	});

	describe('bound, not handled', () => {
		it('is asked once, under the lock, on the answer transaction, then the answer is recorded as without it', async () => {
			asUser(ADMIN);
			const { router, route, asked } = routerAnswering({ handled: false });
			const { store, answer } = answerHarness(timeOffApprovalRow(), router);

			const answered = await answer(REFUSED);

			expect(answered.status).toBe(REFUSED);
			expect(store.commits).toEqual([
				`time-off:time-off-1:${StatusTypesEnum.DENIED}`,
				`request:approval-1:${REFUSED}`
			]);
			expect(route).toHaveBeenCalledTimes(1);
			const [, verdict, actor, transaction] = route.mock.calls[0];
			expect(asked[0]).toMatchObject({ id: 'approval-1', tenantId: TENANT, status: REQUESTED });
			expect(verdict).toBe(REFUSED);
			expect(actor).toEqual({ userId: ADMIN.id, employeeId: null, isTenantAdmin: true });
			expect(fakeManagerOf(transaction)).toBe(store.managers[0]);
		});

		it('keeps the classic refusals: an approver without the time-off route role is still refused (403)', async () => {
			asUser(MARIE);
			const { router } = routerAnswering({ handled: false });
			const { store, answer } = answerHarness(timeOffApprovalRow({ employeeApprovals: [slotOf(MARIE)] }), router);

			await expect(answer(APPROVED)).rejects.toBeInstanceOf(ForbiddenException);
			expect(store.commits).toEqual([]);
		});
	});

	describe('bound, handled', () => {
		it('answers what the router answers, and records none of the classic writes', async () => {
			asUser(MARIE);
			const routed = { ...timeOffApprovalRow({ employeeApprovals: [slotOf(MARIE)] }), name: 'Decided on a task' };
			const { router, route } = routerAnswering({ handled: true, request: routed as never });
			route.mockImplementation(async (_request, _verdict, _actor, transaction) => {
				fakeManagerOf(transaction).write('router:task-decided');
				return { handled: true, request: routed as never };
			});
			const { store, answer } = answerHarness(timeOffApprovalRow({ employeeApprovals: [slotOf(MARIE)] }), router);

			const answered = await answer(APPROVED);

			expect(answered).toMatchObject({ name: 'Decided on a task', status: REQUESTED });
			// What the router wrote on the answer's transaction commits with it; no slot, status or leave moves.
			expect(store.commits).toEqual(['router:task-decided']);
			expect(route.mock.calls[0][2]).toEqual({
				userId: MARIE.id,
				employeeId: MARIE.employeeId,
				isTenantAdmin: false
			});
		});

		it('answers the locked request when the router names none', async () => {
			asUser(ADMIN);
			const { router } = routerAnswering({ handled: true });
			const { store, answer } = answerHarness(timeOffApprovalRow(), router);

			const answered = await answer(APPROVED);

			expect(answered).toMatchObject({ id: 'approval-1', status: REQUESTED });
			expect(store.commits).toEqual([]);
		});

		it('rolls the whole answer back when the router refuses it', async () => {
			asUser(ADMIN);
			const { router, route } = routerAnswering({ handled: true });
			route.mockImplementation(async (_request, _verdict, _actor, transaction) => {
				fakeManagerOf(transaction).write('router:task-decided');
				throw new ForbiddenException('Not an assignee of this step.');
			});
			const { store, answer } = answerHarness(timeOffApprovalRow(), router);

			await expect(answer(APPROVED)).rejects.toBeInstanceOf(ForbiddenException);
			expect(store.commits).toEqual([]);
		});
	});
});

describe('a request approval decided outside its answer, and the request-approval router', () => {
	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		asUser(ADMIN);
	});
	afterEach(() => jest.restoreAllMocks());

	describe('RequestApprovalService.updateStatusRequestApprovalByAdmin (a platform flow settling its own requests)', () => {
		it('tells the router on the transaction, once the status is written', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			onSettledOutside.mockImplementation(async (_request, _status, _actor, transaction) => {
				fakeManagerOf(transaction).write('router:decided-outside');
			});
			const { store, service } = answerHarness(timeOffApprovalRow(), router);

			const settled = await service.updateStatusRequestApprovalByAdmin('approval-1', APPROVED);

			expect(settled.status).toBe(APPROVED);
			expect(store.commits).toEqual([`request:approval-1:${APPROVED}`, 'router:decided-outside']);
			expect(onSettledOutside).toHaveBeenCalledTimes(1);
			const [request, status, actor, transaction] = onSettledOutside.mock.calls[0];
			expect(request).toMatchObject({ id: 'approval-1', status: APPROVED });
			expect(status).toBe(APPROVED);
			expect(actor).toEqual({ userId: ADMIN.id, employeeId: null, isTenantAdmin: true });
			expect(fakeManagerOf(transaction)).toBe(store.managers[0]);
		});

		it('hands the router the row as the lock read it, after an edit landed since the first read', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			const told: Row[] = [];
			onSettledOutside.mockImplementation(async (request) => {
				told.push(copy(request));
			});
			const { store, service } = answerHarness(timeOffApprovalRow({ approvalPolicyId: 'policy-1' }), router);
			jest.spyOn(service, 'findOneByIdString').mockImplementationOnce(async () => {
				const read = copy(store.request);
				// An administrator moves the request to another policy and organization right after this read.
				store.request['approvalPolicyId'] = 'policy-2';
				store.request['organizationId'] = OTHER_ORGANIZATION;
				return read as never;
			});

			await service.updateStatusRequestApprovalByAdmin('approval-1', APPROVED);

			expect(told).toEqual([
				expect.objectContaining({
					id: 'approval-1',
					approvalPolicyId: 'policy-2',
					organizationId: OTHER_ORGANIZATION,
					status: APPROVED
				})
			]);
		});

		it('writes nothing when the router refuses', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			onSettledOutside.mockRejectedValue(new ConflictException('The workflow was decided meanwhile.'));
			const { store, service } = answerHarness(timeOffApprovalRow(), router);

			await expect(service.updateStatusRequestApprovalByAdmin('approval-1', REFUSED)).rejects.toBeInstanceOf(
				ConflictException
			);
			expect(store.commits).toEqual([]);
		});

		it('does not tell the router about a request it did not decide (already decided: 409)', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			const { service } = answerHarness(timeOffApprovalRow({ status: APPROVED }), router);

			await expect(service.updateStatusRequestApprovalByAdmin('approval-1', REFUSED)).rejects.toBeInstanceOf(
				ConflictException
			);
			expect(onSettledOutside).not.toHaveBeenCalled();
		});
	});

	describe('TimeOffStatusHandler (PUT /time-off-request/approval|denied/:id)', () => {
		/** The leave and its approval, over a manager whose writes are logged in order. */
		function timeOffRoute(
			router?: CoreRequestApprovalRouter,
			{
				approval = true,
				approvalOrganizationId = ORGANIZATION,
				approvalType = ApprovalPolicyTypesStringEnum.TIME_OFF,
				ownApproval = null as Row | null
			} = {}
		) {
			const writes: string[] = [];
			const leave = {
				id: 'time-off-1',
				tenantId: TENANT,
				organizationId: ORGANIZATION,
				status: StatusTypesEnum.REQUESTED
			};
			const approvalRow = {
				id: 'approval-1',
				requestId: 'time-off-1',
				requestType: approvalType,
				tenantId: TENANT,
				organizationId: approvalOrganizationId,
				status: REQUESTED
			};
			const queryOf = (row: Row | null) => ({
				where: jest.fn().mockReturnThis(),
				setLock: jest.fn().mockReturnThis(),
				getOne: jest.fn(async () => copy(row))
			});
			const approvalQuery = queryOf(approvalRow);
			if (!approval) {
				approvalQuery.getOne.mockResolvedValue(null);
			}
			const manager = {
				createQueryBuilder: jest.fn((entity: unknown) => {
					if (entity === RequestApproval) {
						return approvalQuery;
					}
					return queryOf(leave);
				}),
				update: jest.fn(async (entity: { name: string }, _criteria: Row, columns: Row) => {
					writes.push(`${entity.name}:${columns['status']}`);
					return { affected: 1 };
				}),
				// The leave's own approval, when the route's lookup found another one.
				findOne: jest.fn(async () => copy(ownApproval))
			};
			const leaves = {
				findOneBy: jest.fn(async () => copy(leave)),
				manager: {
					transaction: jest.fn(async (work: (manager: unknown) => Promise<void>) => await work(manager))
				}
			};
			const balances = { settle: jest.fn(async () => undefined) };
			const handler = new TimeOffStatusHandler(leaves as never, {} as never, balances as never, router);
			const decide = (status: StatusTypesEnum) => handler.execute(new TimeOffStatusCommand('time-off-1', status));
			return { decide, manager, writes };
		}

		it('tells the router, on the decision transaction, after both statuses are written', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			const { decide, manager, writes } = timeOffRoute(router);

			await decide(StatusTypesEnum.DENIED);

			expect(writes).toEqual([`TimeOffRequest:${StatusTypesEnum.DENIED}`, `RequestApproval:${REFUSED}`]);
			expect(onSettledOutside).toHaveBeenCalledTimes(1);
			const [request, status, actor, transaction] = onSettledOutside.mock.calls[0];
			expect(request).toMatchObject({ id: 'approval-1', status: REFUSED });
			expect(status).toBe(REFUSED);
			expect(actor).toEqual({ userId: ADMIN.id, employeeId: null, isTenantAdmin: true });
			expect(transaction).toBe(manager);
			const lastWrite = Math.max(...manager.update.mock.invocationCallOrder);
			expect(lastWrite).toBeLessThan(onSettledOutside.mock.invocationCallOrder[0]);
		});

		it('tells the router nothing about a leave that has no request approval', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			const { decide, writes } = timeOffRoute(router, { approval: false });

			await decide(StatusTypesEnum.APPROVED);

			expect(writes).toEqual([`TimeOffRequest:${StatusTypesEnum.APPROVED}`]);
			expect(onSettledOutside).not.toHaveBeenCalled();
		});

		it("tells the router nothing about another organization's approval that names the leave, and writes as before", async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			const { decide, writes } = timeOffRoute(router, { approvalOrganizationId: OTHER_ORGANIZATION });

			await decide(StatusTypesEnum.APPROVED);

			expect(writes).toEqual([`TimeOffRequest:${StatusTypesEnum.APPROVED}`, `RequestApproval:${APPROVED}`]);
			expect(onSettledOutside).not.toHaveBeenCalled();
		});

		it('tells the router nothing about an approval of another type that names the leave, and writes as before', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			const { decide, writes } = timeOffRoute(router, {
				approvalType: ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING
			});

			await decide(StatusTypesEnum.DENIED);

			expect(writes).toEqual([`TimeOffRequest:${StatusTypesEnum.DENIED}`, `RequestApproval:${REFUSED}`]);
			expect(onSettledOutside).not.toHaveBeenCalled();
		});

		/** The leave's own approval, beside the one the route's lookup found. */
		const leaveOwnApproval = () => ({
			id: 'approval-own',
			requestId: 'time-off-1',
			requestType: ApprovalPolicyTypesStringEnum.TIME_OFF,
			tenantId: TENANT,
			organizationId: ORGANIZATION,
			status: REQUESTED
		});

		it.each([
			['another organization', { approvalOrganizationId: OTHER_ORGANIZATION }],
			['another type', { approvalType: ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING }]
		])(
			"tells the router of the leave's own approval when the route wrote one of %s, and writes as before",
			async (_, found) => {
				const { router, onSettledOutside } = routerAnswering({ handled: false });
				const { decide, manager, writes } = timeOffRoute(router, { ...found, ownApproval: leaveOwnApproval() });

				await decide(StatusTypesEnum.APPROVED);

				expect(writes).toEqual([`TimeOffRequest:${StatusTypesEnum.APPROVED}`, `RequestApproval:${APPROVED}`]);
				expect(manager.findOne).toHaveBeenCalledWith(RequestApproval, {
					where: {
						requestId: 'time-off-1',
						requestType: ApprovalPolicyTypesStringEnum.TIME_OFF,
						tenantId: TENANT,
						organizationId: ORGANIZATION
					},
					loadEagerRelations: false
				});
				expect(onSettledOutside).toHaveBeenCalledTimes(1);
				const [request, status, , transaction] = onSettledOutside.mock.calls[0];
				expect(request).toMatchObject({ id: 'approval-own', status: APPROVED });
				expect(status).toBe(APPROVED);
				expect(transaction).toBe(manager);
			}
		);

		it('reads no other approval when no router is bound', async () => {
			const { decide, manager, writes } = timeOffRoute(undefined, {
				approvalOrganizationId: OTHER_ORGANIZATION,
				ownApproval: leaveOwnApproval()
			});

			await decide(StatusTypesEnum.APPROVED);

			expect(writes).toEqual([`TimeOffRequest:${StatusTypesEnum.APPROVED}`, `RequestApproval:${APPROVED}`]);
			expect(manager.findOne).not.toHaveBeenCalled();
		});

		it('refuses the decision, out of its transaction, when the router refuses', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			onSettledOutside.mockRejectedValue(new ConflictException('The workflow was decided meanwhile.'));
			const { decide } = timeOffRoute(router);

			await expect(decide(StatusTypesEnum.APPROVED)).rejects.toBeInstanceOf(ConflictException);
		});
	});

	describe('EquipmentSharingStatusHandler (PUT /equipment-sharing/approval|refuse/:id)', () => {
		/** The sharing's decision, over a transaction whose writes commit when its body returns. */
		class DecisionService extends EquipmentSharingService {
			readonly commits: string[] = [];
			readonly managers: FakeTransactionManager[] = [];

			constructor() {
				super(
					{ metadata: { tableName: 'equipment_sharing' } } as never,
					{} as never,
					{} as never,
					{ dbConnectionOptions: { type: 'postgres' } } as never
				);
			}

			protected async decisionTransaction<R>(
				work: (transaction: IEquipmentSharingDecisionTransaction, manager: MultiOrmEntityManager) => Promise<R>
			): Promise<R> {
				const manager = new FakeTransactionManager();
				this.managers.push(manager);
				const statements: IEquipmentSharingDecisionTransaction = {
					lockRequestApproval: async (id) => ({
						id,
						requestId: 'sharing-1',
						organizationId: ORGANIZATION,
						createdByUserId: 'user-requester'
					}),
					readRequesters: async () => ({ userIds: [], employeeIds: [] }),
					writeSharingStatus: async (_criteria, status) => {
						manager.write(`equipment-sharing:sharing-1:${status}`);
						return 1;
					},
					writeRequestApprovalStatus: async (id, _tenantId, status) => {
						manager.write(`request:${id}:${status}`);
					}
				};
				const result = await work(statements, manager.asManager());
				this.commits.push(...manager.pending);
				return result;
			}
		}

		function sharingRoute(router?: CoreRequestApprovalRouter) {
			const service = new DecisionService();
			const sharing = { id: 'sharing-1', tenantId: TENANT, organizationId: ORGANIZATION, version: 1 };
			jest.spyOn(service, 'findOneByIdString').mockResolvedValue(sharing as never);
			// The sharing's request approval, stored; the decision's transaction reads it there again.
			const { store, service: approvals } = answerHarness(
				timeOffApprovalRow({
					requestType: ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING,
					requestId: 'sharing-1',
					approvalPolicyId: 'policy-1'
				}),
				router
			);
			const scopedRead = jest.spyOn(approvals, 'findOneByWhereOptions');
			scopedRead.mockImplementation(async () => copy(store.request) as never);
			const handler = new EquipmentSharingStatusHandler(service, approvals, router);
			const decide = (status: RequestApprovalStatusTypesEnum) =>
				handler.execute(new EquipmentSharingStatusCommand('sharing-1', status));
			return { service, decide, store, scopedRead };
		}

		it('tells the router on the decision transaction, after both statuses are written', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			onSettledOutside.mockImplementation(async (_request, _status, _actor, transaction) => {
				fakeManagerOf(transaction).write('router:decided-outside');
			});
			const { service, decide } = sharingRoute(router);

			await decide(APPROVED);

			expect(service.commits).toEqual([
				`equipment-sharing:sharing-1:${APPROVED}`,
				`request:approval-1:${APPROVED}`,
				'router:decided-outside'
			]);
			const [request, status, , transaction] = onSettledOutside.mock.calls[0];
			expect(request).toMatchObject({ id: 'approval-1', status: APPROVED });
			expect(status).toBe(APPROVED);
			expect(fakeManagerOf(transaction)).toBe(service.managers[0]);
		});

		it('commits nothing when the router refuses', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			onSettledOutside.mockRejectedValue(new ConflictException('The workflow was decided meanwhile.'));
			const { service, decide } = sharingRoute(router);

			await expect(decide(REFUSED)).rejects.toBeInstanceOf(ConflictException);
			expect(service.commits).toEqual([]);
		});

		it('hands the router the approval as the decision locked it, after an edit landed since the first read', async () => {
			const { router, onSettledOutside } = routerAnswering({ handled: false });
			const told: Row[] = [];
			onSettledOutside.mockImplementation(async (request) => {
				told.push(copy(request));
			});
			const { decide, store, scopedRead } = sharingRoute(router);
			scopedRead.mockImplementationOnce(async () => {
				const read = copy(store.request);
				// An administrator moves the approval to another policy right after this read.
				store.request['approvalPolicyId'] = 'policy-2';
				return read as never;
			});

			await decide(APPROVED);

			expect(told).toEqual([
				expect.objectContaining({ id: 'approval-1', approvalPolicyId: 'policy-2', status: APPROVED })
			]);
		});

		it('decides as before with no router bound', async () => {
			const { service, decide } = sharingRoute();

			await decide(REFUSED);

			expect(service.commits).toEqual([
				`equipment-sharing:sharing-1:${REFUSED}`,
				`request:approval-1:${REFUSED}`
			]);
		});
	});

	describe('the locked row under MikroORM', () => {
		/** The service whose `serialize` answers as MikroORM's does: no unloaded relation, no unhydrated mirror. */
		class MikroOrmRequestApprovals extends RequestApprovalService {
			constructor() {
				super({} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
			}

			protected serialize(entity: RequestApproval): RequestApproval {
				const serialized = { ...entity };
				delete serialized.approvalPolicy;
				delete serialized.approvalPolicyId;
				return serialized;
			}
		}

		it('carries the policy the row names, from its relation, when the mirror column is not hydrated', async () => {
			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
			const em = {
				findOne: jest.fn(async () => ({
					id: 'approval-1',
					tenantId: TENANT,
					organization: { id: ORGANIZATION },
					approvalPolicy: { id: 'policy-2' }
				}))
			};

			const locked = await new MikroOrmRequestApprovals().lockedRequestOn(
				'approval-1',
				em as unknown as MultiOrmEntityManager
			);

			expect(locked).toMatchObject({
				id: 'approval-1',
				organizationId: ORGANIZATION,
				approvalPolicyId: 'policy-2'
			});
		});
	});
});

describe('RequestApprovalService.settleByWorkflow (the router completes a governed request)', () => {
	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		// The last approver of the workflow: no tenant administrator, no time-off route role.
		asUser(MARIE);
	});
	afterEach(() => jest.restoreAllMocks());

	it('moves the leave and writes the request on one transaction, holding no caller to the leave gate', async () => {
		const { store, service } = answerHarness(timeOffApprovalRow());

		const settled = await service.settleByWorkflow('approval-1', APPROVED, MARIE.id);

		expect(settled).toMatchObject({ id: 'approval-1', status: APPROVED });
		expect(store.managers).toHaveLength(1);
		expect(store.commits).toEqual([
			`time-off:time-off-1:${StatusTypesEnum.APPROVED}`,
			`request:approval-1:${APPROVED}`
		]);
	});

	it('moves an equipment sharing the way an answer moves it', async () => {
		const { store, service } = answerHarness(
			timeOffApprovalRow({ requestType: ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING, requestId: 'sharing-1' })
		);

		await service.settleByWorkflow('approval-1', REFUSED, MARIE.id);

		expect(store.commits).toEqual([`equipment-sharing:sharing-1:${REFUSED}`, `request:approval-1:${REFUSED}`]);
	});

	it('settles a request about no document by writing its status alone', async () => {
		const { store, service } = answerHarness(
			timeOffApprovalRow({ requestType: ApprovalPolicyTypesStringEnum.BUSINESS_TRIP, requestId: null })
		);

		await service.settleByWorkflow('approval-1', APPROVED, MARIE.id);

		expect(store.commits).toEqual([`request:approval-1:${APPROVED}`]);
	});

	it('runs on the transaction it is handed, opening none of its own', async () => {
		const { store, service } = answerHarness(timeOffApprovalRow());
		const open = new FakeTransactionManager();

		await service.settleByWorkflow('approval-1', APPROVED, MARIE.id, open.asManager());

		expect(store.managers).toEqual([]);
		expect(open.pending).toEqual([
			`time-off:time-off-1:${StatusTypesEnum.APPROVED}`,
			`request:approval-1:${APPROVED}`
		]);
	});

	it('settles once: a request that already carries the decision moves nothing again', async () => {
		const { store, service } = answerHarness(timeOffApprovalRow({ status: APPROVED }));

		const settled = await service.settleByWorkflow('approval-1', APPROVED, MARIE.id);

		expect(settled.status).toBe(APPROVED);
		expect(store.commits).toEqual([]);
	});

	it('refuses a request decided the other way (409), and writes nothing', async () => {
		const { store, service } = answerHarness(timeOffApprovalRow({ status: REFUSED }));

		await expect(service.settleByWorkflow('approval-1', APPROVED, MARIE.id)).rejects.toBeInstanceOf(
			ConflictException
		);
		expect(store.commits).toEqual([]);
	});

	it('refuses (409) a leave its own route decided otherwise, and writes nothing', async () => {
		const { store, service } = answerHarness(timeOffApprovalRow());
		store.documents['time-off']['status'] = StatusTypesEnum.DENIED;

		await expect(service.settleByWorkflow('approval-1', APPROVED, MARIE.id)).rejects.toBeInstanceOf(
			ConflictException
		);
		expect(store.commits).toEqual([]);
	});

	it("does not move a document outside the request's organization (404), and writes nothing", async () => {
		const { store, service } = answerHarness(timeOffApprovalRow());
		store.documents['time-off']['organizationId'] = OTHER_ORGANIZATION;

		await expect(service.settleByWorkflow('approval-1', APPROVED, MARIE.id)).rejects.toBeInstanceOf(
			NotFoundException
		);
		expect(store.commits).toEqual([]);
	});

	it("moves the tenant's document when the request names no organization", async () => {
		const { store, service } = answerHarness(timeOffApprovalRow({ organizationId: null }));
		store.documents['time-off']['organizationId'] = OTHER_ORGANIZATION;

		await service.settleByWorkflow('approval-1', APPROVED, MARIE.id);

		expect(store.commits).toEqual([
			`time-off:time-off-1:${StatusTypesEnum.APPROVED}`,
			`request:approval-1:${APPROVED}`
		]);
	});

	it('finds no request of another tenant, or without a tenant (404)', async () => {
		const { store, service } = answerHarness(timeOffApprovalRow({ tenantId: 'tenant-b' }));

		await expect(service.settleByWorkflow('approval-1', APPROVED, MARIE.id)).rejects.toBeInstanceOf(
			NotFoundException
		);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(null);
		await expect(service.settleByWorkflow('approval-1', APPROVED, MARIE.id)).rejects.toBeInstanceOf(
			NotFoundException
		);
		expect(store.commits).toEqual([]);
	});
});
