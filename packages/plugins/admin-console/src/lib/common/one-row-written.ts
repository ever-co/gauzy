import { UpdateResult } from 'typeorm';

/**
 * Whether a conditional update wrote exactly one row: the compare-and-set of a version or a status held, on either
 * ORM (`CrudService.update` answers MikroORM's count in the same `affected` member).
 *
 * @param result What `CrudService.update` answered.
 */
export function oneRowWritten(result: UpdateResult | object): boolean {
	return 'affected' in result && result.affected === 1;
}
