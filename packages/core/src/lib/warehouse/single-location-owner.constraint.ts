import { ValidationArguments, ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';
import { IWarehouse } from '@gauzy/contracts';

export const SINGLE_LOCATION_OWNER_MESSAGE =
	'A stock location has either a customer or a supplier as its owner, not both.';

/** Whether the location names at most one owner. */
export function hasSingleLocationOwner(location: Pick<IWarehouse, 'ownerContactId' | 'ownerVendorId'>): boolean {
	return !location.ownerContactId || !location.ownerVendorId;
}

/**
 * A stock location is kept for one customer or held by one supplier, never both.
 *
 * PostgreSQL and SQLite refuse such a row themselves. MySQL cannot: it allows no check on a column that a foreign key
 * sets to null, so there each writer holds the rule: a request body by this constraint, an archive by its import.
 */
@ValidatorConstraint({ name: 'SingleLocationOwner', async: false })
export class SingleLocationOwnerConstraint implements ValidatorConstraintInterface {
	validate(_value: unknown, { object }: ValidationArguments): boolean {
		return hasSingleLocationOwner(object);
	}

	defaultMessage(): string {
		return SINGLE_LOCATION_OWNER_MESSAGE;
	}
}
