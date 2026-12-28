import { ValidationArguments, ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';
import { IWarehouse } from '@gauzy/contracts';

/**
 * A stock location is kept for one customer or held by one supplier, never both.
 *
 * PostgreSQL and SQLite refuse such a row themselves. MySQL cannot: it allows no check on a column that a foreign key
 * sets to null, so there this rule is the only one.
 */
@ValidatorConstraint({ name: 'SingleLocationOwner', async: false })
export class SingleLocationOwnerConstraint implements ValidatorConstraintInterface {
	validate(_value: unknown, { object }: ValidationArguments): boolean {
		const { ownerContactId, ownerVendorId } = object as Partial<IWarehouse>;
		return !ownerContactId || !ownerVendorId;
	}

	defaultMessage(): string {
		return 'A stock location has either a customer or a supplier as its owner, not both.';
	}
}
