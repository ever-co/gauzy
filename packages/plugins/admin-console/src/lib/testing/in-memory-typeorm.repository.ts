import { FindOperator } from 'typeorm';

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Order = Record<string, 'ASC' | 'DESC'>;

interface IFindOptions {
	where?: Where;
	order?: Order;
	take?: number;
	skip?: number;
}

/** A unique index: its columns, and, for a partial one, which rows it covers. */
export type UniqueKey =
	readonly string[] | { readonly columns: readonly string[]; readonly covers: (row: Row) => boolean };

function columnsOf(key: UniqueKey): readonly string[] {
	if ('columns' in key) {
		return key.columns;
	}
	return key;
}

function covers(key: UniqueKey, row: Row): boolean {
	if ('covers' in key) {
		return key.covers(row);
	}
	return true;
}

/** The error a database answers a second row with the same unique key with. */
export class UniqueViolation extends Error {
	readonly code = '23505';
}

function comparable(value: unknown): unknown {
	if (value instanceof Date) {
		return value.getTime();
	}
	return value;
}

function isAbsent(value: unknown): boolean {
	return value === null || value === undefined;
}

function sameValue(stored: unknown, expected: unknown): boolean {
	return comparable(stored) === comparable(expected);
}

function ascending(left: unknown, right: unknown): number {
	const a = comparable(left) as number | string;
	const b = comparable(right) as number | string;
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

function satisfiesOperator(stored: unknown, operator: FindOperator<unknown>): boolean {
	switch (operator.type) {
		case 'in':
			return (operator.value as unknown as unknown[]).some((value) => sameValue(stored, value));
		case 'isNull':
			return isAbsent(stored);
		case 'not':
			return !satisfies(stored, operator.child ?? operator.value);
		case 'moreThanOrEqual':
			return ascending(stored, operator.value) >= 0;
		case 'between': {
			const [low, high] = operator.value as unknown as unknown[];
			const aboveLow = ascending(stored, low) >= 0;
			const belowHigh = ascending(stored, high) <= 0;
			return aboveLow && belowHigh;
		}
		default:
			throw new Error(`The in-memory repository does not read the "${operator.type}" operator.`);
	}
}

function satisfies(stored: unknown, condition: unknown): boolean {
	if (condition instanceof FindOperator) {
		return satisfiesOperator(stored, condition);
	}
	return sameValue(stored, condition);
}

function whereOf(criteria: Where | string): Where {
	if (typeof criteria === 'string') {
		return { id: criteria };
	}
	return criteria;
}

function matches(row: Row, where: Where = {}): boolean {
	return Object.entries(where).every(([column, condition]) => satisfies(row[column], condition));
}

function byOrder(order: Order): (left: Row, right: Row) => number {
	return (left, right) => {
		for (const [column, direction] of Object.entries(order)) {
			const compared = ascending(left[column], right[column]);
			if (compared === 0) {
				continue;
			}
			if (direction === 'DESC') {
				return -compared;
			}
			return compared;
		}
		return 0;
	};
}

/**
 * A TypeORM repository double over an array, for the services that read and write through `CrudService`: it
 * answers `find`, `count`, `update`, `create` and `save` with the `where` operators those services state (`In`,
 * `IsNull`, `Not`, `MoreThanOrEqual`, `Between`), and refuses a second row with the same unique key as a database does.
 */
export class InMemoryTypeOrmRepository<T extends object> {
	readonly rows: Row[] = [];
	private sequence = 0;

	/** @param uniqueKeys The column sets no two rows may share, as the table's unique indexes. */
	constructor(private readonly uniqueKeys: readonly UniqueKey[] = []) {}

	/** Stores rows as they are, with an id and a creation instant when they have none. */
	seed(...rows: Partial<T>[]): Row[] {
		return rows.map((row) => this.insert({ ...(row as Row) }));
	}

	async find(options: IFindOptions = {}): Promise<T[]> {
		const found = this.rows.filter((row) => matches(row, options.where));
		const ordered = [...found].sort(byOrder(options.order ?? {}));
		const start = options.skip ?? 0;
		const end = start + (options.take ?? ordered.length);
		return ordered.slice(start, end).map((row) => ({ ...row }) as T);
	}

	async count(options: IFindOptions = {}): Promise<number> {
		return this.rows.filter((row) => matches(row, options.where)).length;
	}

	async update(criteria: Where | string, patch: Row): Promise<{ affected: number }> {
		const where = whereOf(criteria);
		const targets = this.rows.filter((row) => matches(row, where));
		for (const row of targets) {
			Object.assign(row, patch, { updatedAt: new Date() });
		}
		return { affected: targets.length };
	}

	create(partial: Partial<T>): T {
		return { ...partial } as T;
	}

	async save(entity: Partial<T>): Promise<T> {
		const row = entity as Row;
		const stored = this.rows.find((candidate) => candidate.id === row.id);
		if (stored) {
			Object.assign(stored, row, { updatedAt: new Date() });
			return { ...stored } as T;
		}
		return { ...this.insert({ ...row }) } as T;
	}

	private insert(row: Row): Row {
		this.assertUnique(row);
		this.sequence += 1;
		const id = `00000000-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`;
		const now = new Date();
		const stored: Row = { id, createdAt: now, updatedAt: now, ...row };
		this.rows.push(stored);
		return stored;
	}

	private assertUnique(row: Row): void {
		for (const key of this.uniqueKeys) {
			const columns = columnsOf(key);
			const values = columns.map((column) => row[column]);
			const isKeyed = values.every((value) => !isAbsent(value)) && covers(key, row);
			const clash = this.rows.some((stored) => {
				const sameKey = columns.every((column, index) => sameValue(stored[column], values[index]));
				return sameKey && covers(key, stored);
			});
			if (isKeyed && clash) {
				throw new UniqueViolation(`duplicate key value violates unique constraint (${columns.join(', ')})`);
			}
		}
	}
}
