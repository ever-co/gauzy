/**
 * This import must stay first, before any import that pulls a core service or controller (see `expense.bulk.spec.ts`).
 */
import '../core/entities/internal';

import { CurrenciesEnum } from '@gauzy/contracts';
import { singleRouteBody } from '../api';
import { RequestContext } from '../core/context';
import { EmployeeBelongsToOrganizationConstraint } from '../shared/validators/constraints/employee-belongs-to-organization.constraint';
import { OrganizationBelongsToUserConstraint } from '../shared/validators/constraints/organization-belongs-to-user.constraint';
import { ExpenseController } from './expense.controller';

/**
 * The columns that tie an expense to a claim are written by the claim alone. A body of `POST /expense`,
 * `POST /expense/bulk` or `PUT /expense/:id` that states them reaches the handler without them: the claim's approval
 * cannot be given, or a direct expense hidden, through an expense route. Nor does a body name a stored row: the write
 * behind the create route updates the row an id names, so an id that passed would change a claim's expense. The bulk
 * route is covered in `expense.bulk.spec.ts`.
 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const CLAIM = '00000000-0000-4000-8000-000000000003';

const BODY = { organizationId: ORGANIZATION, amount: 24.5, currency: CurrenciesEnum.EUR, notes: 'Taxi' };
const CLAIM_COLUMNS = { approvalState: 'APPROVED', source: 'CLAIM', expenseClaimId: CLAIM };

describe('the expense routes ignore the columns of an expense claim', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1' } as never);
		jest.spyOn(OrganizationBelongsToUserConstraint.prototype, 'checkOrganizationExistence').mockResolvedValue(true);
		jest.spyOn(EmployeeBelongsToOrganizationConstraint.prototype, 'validate').mockResolvedValue(true);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each(['create', 'update'] as const)(
		'drops them from the body of the %s route, and keeps the rest',
		async (route) => {
			const accepted = await singleRouteBody<Record<string, unknown>>(
				ExpenseController,
				route
			)({
				...BODY,
				...CLAIM_COLUMNS,
				id: CLAIM
			});

			expect(accepted).toMatchObject(BODY);
			expect(Object.keys(CLAIM_COLUMNS).filter((column) => column in accepted)).toEqual([]);
			expect(accepted).not.toHaveProperty('id');
		}
	);

	it('hands both commands a body without them', async () => {
		const executed: Array<Record<string, any>> = [];
		const commandBus = { execute: jest.fn(async (command) => executed.push(command)) };
		const unused = {} as never;
		const controller = new ExpenseController(unused, unused, unused, commandBus as never, unused, unused);
		const body = { ...BODY, ...CLAIM_COLUMNS };

		await controller.create(await singleRouteBody<never>(ExpenseController, 'create')(body));
		await controller.update('x-1', await singleRouteBody<never>(ExpenseController, 'update')(body));

		const [creation, update] = executed;
		for (const entity of [creation.input, update.entity]) {
			expect(entity).toMatchObject({ amount: 24.5, notes: 'Taxi' });
			expect(Object.keys(CLAIM_COLUMNS).filter((column) => column in entity)).toEqual([]);
		}
	});
});
