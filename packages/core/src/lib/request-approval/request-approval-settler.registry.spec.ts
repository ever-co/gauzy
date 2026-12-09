// Must stay first: loads the entity graph before the service and the handler pull an entity.
import '../core/entities/internal';

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ApprovalPolicyTypesStringEnum, RequestApprovalStatusTypesEnum, StatusTypesEnum } from '@gauzy/contracts';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMEnum } from '../core/utils';
import { settleEquipmentSharing, settleTimeOffRequest } from './linked-document.settlement';
import {
	RequestApprovalSettler,
	registerRequestApprovalSettler,
	requestApprovalSettlerOf
} from './request-approval-settler.registry';
import {
	ADMIN,
	MARIE,
	ORGANIZATION,
	OTHER_ORGANIZATION,
	PAUL,
	Row,
	answerHarness,
	asUser,
	copy,
	fakeManagerOf,
	slotOf,
	timeOffApprovalRow
} from './testing/request-approval-answer.harness';

/**
 * The core settler registry: one settler per request type, run on the decision's transaction, the same whether the
 * request is decided on the Approvals page, through an approver's answer or by a completed workflow.
 */

const { APPROVED, REFUSED } = RequestApprovalStatusTypesEnum;

/** A request type a feature files request approvals of, with its own record. */
const CHANGE_REQUEST = 'ACME_CHANGE_REQUEST';

/** The settler the feature registers once, at load; each test reads and drives it through `settle`. */
const settle = jest.fn<ReturnType<RequestApprovalSettler>, Parameters<RequestApprovalSettler>>();
const asked: Row[] = [];
registerRequestApprovalSettler(CHANGE_REQUEST, async (request, status, actor, transaction) => {
	asked.push(copy(request));
	await settle(request, status, actor, transaction);
});

/** A request approval about one change request, open, needing `min_count` approvals. */
const changeRequestRow = (overrides: Row = {}) =>
	timeOffApprovalRow({
		name: 'Change of Acme bill of materials',
		requestType: CHANGE_REQUEST,
		requestId: 'cr-1',
		...overrides
	});

/** The settler moves its record on the decision's transaction: the write commits, or not, with the decision. */
function settlerWritesItsRecord() {
	settle.mockImplementation(async (request, status, _actor, transaction) => {
		fakeManagerOf(transaction.manager).write(`change-request:${request.requestId}:${status}`);
	});
}

describe('the request approval settler registry', () => {
	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
		settle.mockReset();
		asked.length = 0;
		settlerWritesItsRecord();
	});
	afterEach(() => jest.restoreAllMocks());

	describe('a registered request type is settled once', () => {
		it('on the Approvals page: an administrator decides it, and the settler runs once on the answer', async () => {
			asUser(ADMIN);
			const { store, answer } = answerHarness(changeRequestRow());

			await answer(APPROVED);

			expect(settle).toHaveBeenCalledTimes(1);
			const [, status, actor, transaction] = settle.mock.calls[0];
			// The request as the answer's lock read it, with the decision applied.
			expect(asked[0]).toMatchObject({ id: 'approval-1', requestType: CHANGE_REQUEST, status: APPROVED });
			expect(status).toBe(APPROVED);
			expect(actor).toEqual({ userId: ADMIN.id, employeeId: null, isTenantAdmin: true });
			expect(fakeManagerOf(transaction.manager)).toBe(store.managers[0]);
			// Its record moves in the same commit as the request.
			expect(store.commits).toEqual([`change-request:cr-1:${APPROVED}`, `request:approval-1:${APPROVED}`]);
		});

		it('through an approver: an approval below min_count settles nothing', async () => {
			asUser(MARIE);
			const { store, answer } = answerHarness(
				changeRequestRow({ min_count: 2, employeeApprovals: [slotOf(MARIE), slotOf(PAUL)] })
			);

			await answer(APPROVED);

			expect(settle).not.toHaveBeenCalled();
			expect(store.commits).toEqual([`slot:employee:slot-${MARIE.id}:${APPROVED}`]);
		});

		it('through an approver: the approval min_count needs settles it once', async () => {
			asUser(PAUL);
			const approvedByMarie = { ...slotOf(MARIE), status: APPROVED, updatedByUserId: MARIE.id };
			const { store, answer } = answerHarness(
				changeRequestRow({ min_count: 2, employeeApprovals: [approvedByMarie, slotOf(PAUL)] })
			);

			await answer(APPROVED);

			expect(settle).toHaveBeenCalledTimes(1);
			expect(settle.mock.calls[0][2]).toEqual({
				userId: PAUL.id,
				employeeId: PAUL.employeeId,
				isTenantAdmin: false
			});
			expect(store.commits).toEqual([
				`change-request:cr-1:${APPROVED}`,
				`slot:employee:slot-${PAUL.id}:${APPROVED}`,
				`request:approval-1:${APPROVED}`
			]);
		});

		it('through an approver: a refusal settles it once, refused', async () => {
			asUser(MARIE);
			const { store, answer } = answerHarness(
				changeRequestRow({ min_count: 2, employeeApprovals: [slotOf(MARIE), slotOf(PAUL)] })
			);

			await answer(REFUSED);

			expect(settle).toHaveBeenCalledTimes(1);
			expect(settle.mock.calls[0][1]).toBe(REFUSED);
			expect(store.commits[0]).toBe(`change-request:cr-1:${REFUSED}`);
		});

		it('by a completed workflow, once however many times the completion arrives', async () => {
			asUser(MARIE);
			const { store, service } = answerHarness(changeRequestRow());

			await service.settleByWorkflow('approval-1', APPROVED, MARIE.id);
			store.request['status'] = APPROVED;
			await service.settleByWorkflow('approval-1', APPROVED, MARIE.id);

			expect(settle).toHaveBeenCalledTimes(1);
			const [, status, actor, transaction] = settle.mock.calls[0];
			// The same request an answer hands over: as its lock read it, with the decision applied.
			expect(asked[0]).toMatchObject({ id: 'approval-1', requestType: CHANGE_REQUEST, status: APPROVED });
			expect(status).toBe(APPROVED);
			expect(actor).toEqual({ userId: MARIE.id });
			// In the request's own organization, whoever is signed in.
			expect(transaction.isInScope(ORGANIZATION)).toBe(true);
			expect(transaction.isInScope(OTHER_ORGANIZATION)).toBe(false);
			expect(store.commits).toEqual([`change-request:cr-1:${APPROVED}`, `request:approval-1:${APPROVED}`]);
		});

		it('not again by the platform flow that settles the record itself', async () => {
			asUser(ADMIN);
			const { store, service } = answerHarness(changeRequestRow());

			await service.updateStatusRequestApprovalByAdmin('approval-1', APPROVED);

			expect(settle).not.toHaveBeenCalled();
			expect(store.commits).toEqual([`request:approval-1:${APPROVED}`]);
		});
	});

	describe('a refused decision rolls back with its settler', () => {
		it('when the settler refuses the answer, neither its record nor the answer is written', async () => {
			asUser(ADMIN);
			settle.mockImplementation(async (request, status, _actor, transaction) => {
				fakeManagerOf(transaction.manager).write(`change-request:${request.requestId}:${status}`);
				throw new ConflictException('The change request was released meanwhile.');
			});
			const { store, answer } = answerHarness(changeRequestRow());

			await expect(answer(APPROVED)).rejects.toBeInstanceOf(ConflictException);
			expect(store.commits).toEqual([]);
		});

		it('when the settler refuses the workflow decision, neither its record nor the request is written', async () => {
			asUser(MARIE);
			settle.mockRejectedValue(new ForbiddenException('The change request is locked.'));
			const { store, service } = answerHarness(changeRequestRow());

			await expect(service.settleByWorkflow('approval-1', REFUSED, MARIE.id)).rejects.toBeInstanceOf(
				ForbiddenException
			);
			expect(store.commits).toEqual([]);
		});
	});

	describe('a duplicate registration fails at boot', () => {
		it('refuses a second settler for a type that has one, naming the type', () => {
			expect(() => registerRequestApprovalSettler(CHANGE_REQUEST, async () => undefined)).toThrow(
				/ACME_CHANGE_REQUEST/
			);
		});

		it.each([ApprovalPolicyTypesStringEnum.TIME_OFF, ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING])(
			'refuses a settler for %s, which keeps its own',
			(type) => {
				expect(() => registerRequestApprovalSettler(type, async () => undefined)).toThrow(type);
			}
		);

		it('changes nothing when the same settler is registered again', () => {
			const settler: RequestApprovalSettler = async () => undefined;
			registerRequestApprovalSettler('ACME_PURCHASE_CHANGE', settler);

			expect(() => registerRequestApprovalSettler('ACME_PURCHASE_CHANGE', settler)).not.toThrow();
			expect(requestApprovalSettlerOf('ACME_PURCHASE_CHANGE')).toBe(settler);
		});

		it('refuses a registration naming no type or no settler', () => {
			expect(() => registerRequestApprovalSettler('', async () => undefined)).toThrow();
			expect(() => registerRequestApprovalSettler('ACME_EMPTY', undefined as never)).toThrow(/ACME_EMPTY/);
		});
	});

	describe('time off and equipment sharing are settled exactly as before, through the registry', () => {
		it('registers their existing settlement', () => {
			expect(requestApprovalSettlerOf(ApprovalPolicyTypesStringEnum.TIME_OFF)).toBe(settleTimeOffRequest);
			expect(requestApprovalSettlerOf(ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING)).toBe(
				settleEquipmentSharing
			);
		});

		it.each([
			[APPROVED, StatusTypesEnum.APPROVED],
			[REFUSED, StatusTypesEnum.DENIED]
		])(
			'an administrator deciding a time-off request (%p) moves the leave to %p, then the request',
			async (verdict, leave) => {
				asUser(ADMIN);
				const { store, answer } = answerHarness(timeOffApprovalRow({ min_count: 3 }));

				const answered = await answer(verdict);

				expect(answered.status).toBe(verdict);
				expect(store.commits).toEqual([`time-off:time-off-1:${leave}`, `request:approval-1:${verdict}`]);
			}
		);

		it('a leave already carrying the decision is written as decided, with no move', async () => {
			asUser(ADMIN);
			const { store, answer } = answerHarness(timeOffApprovalRow());
			store.documents['time-off']['status'] = StatusTypesEnum.APPROVED;

			await answer(APPROVED);

			expect(store.commits).toEqual([`request:approval-1:${APPROVED}`]);
		});

		it('a leave decided the other way is a conflict, and nothing is written', async () => {
			asUser(ADMIN);
			const { store, answer } = answerHarness(timeOffApprovalRow());
			store.documents['time-off']['status'] = StatusTypesEnum.DENIED;

			await expect(answer(APPROVED)).rejects.toBeInstanceOf(ConflictException);
			expect(store.commits).toEqual([]);
		});

		it('an approver without the time-off route role is still refused before anything is written', async () => {
			asUser(MARIE);
			const { store, answer } = answerHarness(timeOffApprovalRow({ employeeApprovals: [slotOf(MARIE)] }));

			await expect(answer(APPROVED)).rejects.toBeInstanceOf(ForbiddenException);
			expect(store.commits).toEqual([]);
		});

		it('an equipment sharing follows the request it is about', async () => {
			asUser(ADMIN);
			const { store, answer } = answerHarness(
				timeOffApprovalRow({
					requestType: ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING,
					requestId: 'sharing-1'
				})
			);

			await answer(REFUSED);

			expect(store.commits).toEqual([`equipment-sharing:sharing-1:${REFUSED}`, `request:approval-1:${REFUSED}`]);
		});

		it('a request type without a settler moves no record, as before', async () => {
			asUser(ADMIN);
			const { store, answer } = answerHarness(
				timeOffApprovalRow({ requestType: ApprovalPolicyTypesStringEnum.BUSINESS_TRIP, requestId: null })
			);

			await answer(APPROVED);

			expect(settle).not.toHaveBeenCalled();
			expect(store.commits).toEqual([`request:approval-1:${APPROVED}`]);
		});
	});
});
