import { FindOperator, ILike } from 'typeorm';
import { MultiORMEnum } from '../core/utils';
import { actualExpenseCondition, onlyActualExpenses } from './expense-actual.filter';

/**
 * The condition every expense read carries, in the form each ORM reads. What it selects from real rows is measured in
 * `expense-claim-rows.orm-parity.spec.ts`; here, that it narrows what a caller asked for and never replaces it.
 */

/** A find operator as its name and its operands, whatever the operands are. */
const read = (value: unknown): unknown => {
	if (!(value instanceof FindOperator)) {
		return value;
	}
	const operands = value.value as unknown;
	return { [value.type]: Array.isArray(operands) ? operands.map(read) : read(operands) };
};

const DIRECT_OR_APPROVED = { or: [{ isNull: undefined }, { equal: 'APPROVED' }] };
const MIKRO_DIRECT_OR_APPROVED = { $or: [{ approvalState: null }, { approvalState: 'APPROVED' }] };

describe('the condition of an expense that is spending', () => {
	it('is no approval state, or APPROVED', () => {
		expect(read(actualExpenseCondition(MultiORMEnum.TypeORM).approvalState)).toEqual(DIRECT_OR_APPROVED);
		expect(actualExpenseCondition(MultiORMEnum.MikroORM)).toEqual(MIKRO_DIRECT_OR_APPROVED);
	});
});

describe('onlyActualExpenses under TypeORM', () => {
	const narrow = (where: unknown) => onlyActualExpenses(where, MultiORMEnum.TypeORM) as any;

	it('adds the condition beside the conditions stated, and changes none of them nor the object handed over', () => {
		const notes = ILike('%train%');
		const where = { organizationId: 'acme-west', notes };

		const narrowed = narrow(where);

		expect(narrowed.organizationId).toBe('acme-west');
		expect(narrowed.notes).toBe(notes);
		expect(read(narrowed.approvalState)).toEqual(DIRECT_OR_APPROVED);
		expect(where).toEqual({ organizationId: 'acme-west', notes });
	});

	it('narrows a read with no conditions, an empty one and an empty list alike', () => {
		for (const where of [undefined, null, {}, []]) {
			const narrowed = narrow(where);
			expect(Object.keys(narrowed)).toEqual(['approvalState']);
			expect(read(narrowed.approvalState)).toEqual(DIRECT_OR_APPROVED);
		}
	});

	it('narrows every alternative of a list, so none of them lets an unapproved line back in', () => {
		const narrowed = narrow([{ splitExpense: true }, { employee: { id: 'marie' } }]);

		expect(narrowed).toHaveLength(2);
		expect(narrowed[0].splitExpense).toBe(true);
		expect(narrowed[1].employee).toEqual({ id: 'marie' });
		expect(narrowed.map((alternative: any) => read(alternative.approvalState))).toEqual([
			DIRECT_OR_APPROVED,
			DIRECT_OR_APPROVED
		]);
	});

	it('keeps a state the caller filters on, under the condition: DRAFT asks for nothing, not for the drafts', () => {
		expect(read(narrow({ approvalState: 'DRAFT' }).approvalState)).toEqual({
			and: [{ equal: 'DRAFT' }, DIRECT_OR_APPROVED]
		});
		expect(read(narrow({ approvalState: null }).approvalState)).toEqual({
			and: [{ isNull: undefined }, DIRECT_OR_APPROVED]
		});
		expect(read(narrow({ approvalState: ILike('D%') }).approvalState)).toEqual({
			and: [{ ilike: 'D%' }, DIRECT_OR_APPROVED]
		});
	});

	it('narrows a number or a boolean as a read with no conditions, alone or among the alternatives', () => {
		for (const where of [5, true, false]) {
			expect(Object.keys(narrow(where))).toEqual(['approvalState']);
			const [alternative] = narrow([where]);
			expect(read(alternative.approvalState)).toEqual(DIRECT_OR_APPROVED);
		}
	});

	it('hands text on as conditions on columns that do not exist, for the read to refuse', () => {
		expect(Object.keys(narrow('1=1'))).toEqual(['0', '1', '2', 'approvalState']);
	});
});

describe('onlyActualExpenses under MikroORM', () => {
	const narrow = (where: unknown) => onlyActualExpenses(where, MultiORMEnum.MikroORM) as any;

	it('adds the condition to the filter’s conjunction, beside the members stated', () => {
		expect(narrow({ organizationId: 'acme-west', approvalState: 'DRAFT' })).toEqual({
			organizationId: 'acme-west',
			approvalState: 'DRAFT',
			$and: [MIKRO_DIRECT_OR_APPROVED]
		});
		expect(narrow(undefined)).toEqual({ $and: [MIKRO_DIRECT_OR_APPROVED] });
	});

	it('keeps a conjunction that is there already, as a list or as one member', () => {
		const stated = { $or: [{ currency: 'EUR' }, { currency: 'CHF' }] };

		expect(narrow({ $and: [stated] })).toEqual({ $and: [stated, MIKRO_DIRECT_OR_APPROVED] });
		expect(narrow({ $and: stated })).toEqual({ $and: [stated, MIKRO_DIRECT_OR_APPROVED] });
	});

	it('narrows every alternative of a list', () => {
		expect(narrow([{ splitExpense: true }, { employeeId: 'marie' }])).toEqual([
			{ splitExpense: true, $and: [MIKRO_DIRECT_OR_APPROVED] },
			{ employeeId: 'marie', $and: [MIKRO_DIRECT_OR_APPROVED] }
		]);
	});
});
