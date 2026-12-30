import * as csv from 'csv-parser';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FindOptionsWhere, IsNull, ObjectLiteral, Repository } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { v4 as uuidv4 } from 'uuid';
import { ID } from '@gauzy/contracts';
import { IRepositoryModel } from '../repositories/repositories.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The columns every table maps by itself: the importing tenant's, or the user who wrote the row. */
const BASE_COLUMNS: readonly string[] = Object.freeze([
	'tenantId',
	'organizationId',
	'createdByUserId',
	'updatedByUserId',
	'deletedByUserId'
]);

/** A link of a written row to a row the archive holds further down. */
interface IOpenLink {
	repository: Repository<ObjectLiteral>;
	rowId: ID;
	column: ColumnMetadata;
	sourceId: string;
	/** Whether the row was imported before. It keeps the link it has until then, where a new row has none. */
	wasImported: boolean;
	/** Whether the import goes on when the database refuses the link, as it does for a row of a plugin. */
	mayBeRefused: boolean;
}

/** A row of the archive that cannot be written before another one. */
interface IWaitingRow {
	item: IRepositoryModel;
	row: Record<string, unknown>;
}

/** A row of the archive that is missing, or that lacks a link. */
export interface IIncompleteRow {
	table: string;
	rowId: unknown;
	reason: string;
}

/** The id a row of the archive got in the importing tenant, or `undefined` while it is not imported. */
export type ImportedIdLookup = (sourceId: string, table?: string) => Promise<ID | undefined>;

/** Writes a row of the archive that waited for another one. */
export type WriteRow = (item: IRepositoryModel, row: Record<string, unknown>) => Promise<void>;

/**
 * The links between the rows of one archive.
 *
 * An imported row gets an id of its own, so every id it holds has to follow. The relations an entity declares are
 * mapped by the graph. Many entities of the plugins hold an id in a plain column instead (`inbox_item_recipient`
 * names its inbox item that way), and any link can name a row that is imported later (a reply comes before its
 * message). This class maps the first and completes the second. A row that cannot be without the later one waits for it.
 */
export class ImportedLinks {
	private readonly openLinks = new Map<string, IOpenLink[]>();
	private readonly importedTables = new Set<string>();
	/** The rows that wait, by the table they wait for. */
	private readonly waitingRows = new Map<string, IWaitingRow[]>();
	/** The table each waiting row waits for, by the id the archive gives the row. */
	private readonly awaitedTables = new Map<unknown, string>();

	/**
	 * @param tableOfRow - The table of each row in the archive, by the row's id.
	 * @param importedIdOf - Finds the new id of a row that is already imported.
	 * @param isCleanup - Whether the tenant's rows were wiped first. No refusal is passed over then.
	 */
	constructor(
		private readonly tableOfRow: ReadonlyMap<string, string>,
		private readonly importedIdOf: ImportedIdLookup,
		private readonly isCleanup = false
	) {}

	/**
	 * Reads which table each row of an extracted archive belongs to.
	 *
	 * @param extractPath - The folder of the extracted archive.
	 * @param tables - The tables the import knows.
	 */
	static async tablesOfRows(extractPath: string, tables: readonly string[]): Promise<Map<string, string>> {
		const tableOfRow = new Map<string, string>();
		for (const table of tables) {
			const file = path.join(extractPath, `${table}.csv`);
			if (!fs.existsSync(file)) {
				continue;
			}
			for await (const row of fs.createReadStream(file, 'utf8').pipe(csv())) {
				if (UUID.test(row.id)) {
					tableOfRow.set(row.id, table);
				}
			}
		}
		return tableOfRow;
	}

	/**
	 * Keeps a row back that cannot be without a row the archive holds further down, until {@link complete} hands it over.
	 *
	 * @param item - The table being imported.
	 * @param row - The row as the archive states it.
	 * @returns Whether the row waits.
	 */
	async holdBack(item: IRepositoryModel, row: Record<string, unknown>): Promise<boolean> {
		for (const sourceId of this.requiredIds(item, row)) {
			const table = this.awaitedTables.get(sourceId) ?? this.laterTableOf(sourceId);
			const hasToWait = !!table && !(await this.importedIdOf(sourceId));
			if (hasToWait) {
				const rows = this.waitingRows.get(table) ?? [];
				rows.push({ item, row });
				this.waitingRows.set(table, rows);
				this.awaitedTables.set(row.id, table);
				return true;
			}
		}
		return false;
	}

	/**
	 * Maps the ids a row holds in plain columns. One that belongs to a row further down is left empty until
	 * {@link complete}: the id of the archive can belong to a row of another tenant on this server. A row that was imported
	 * before keeps the link it has instead. An id the archive does not hold stays as it is.
	 *
	 * @param item - The table being imported.
	 * @param row - The mapped row, changed in place.
	 * @param rowSourceId - The id the archive gives the row.
	 * @param wasImported - Whether the row was imported before.
	 * @returns Whether the row can be written: not when it needs a row of the archive that was left out.
	 */
	async mapPlainColumns(
		item: IRepositoryModel,
		row: Record<string, unknown>,
		rowSourceId?: string,
		wasImported = false
	): Promise<boolean> {
		for (const column of this.plainColumns(item)) {
			const sourceId = row[column.propertyName];
			if (!this.isId(sourceId)) {
				continue;
			}
			const importedId = await this.importedIdOf(sourceId);
			const isInArchive = this.tableOfRow.has(sourceId);
			if (importedId) {
				row[column.propertyName] = importedId;
			} else if (isInArchive && column.isNullable && wasImported) {
				delete row[column.propertyName];
			} else if (isInArchive && column.isNullable) {
				row[column.propertyName] = null;
			} else if (sourceId === rowSourceId) {
				// The row names itself. `remember` writes its new id once it has one.
				row[column.propertyName] = uuidv4();
			} else if (isInArchive) {
				return false;
			}
		}
		return true;
	}

	/**
	 * Remembers the links of a written row whose other end is not imported yet, and completes those to itself.
	 *
	 * @param item - The table being imported.
	 * @param rowId - The id the row got.
	 * @param source - The row as the archive states it.
	 * @param row - The row as it was written.
	 * @param wasImported - Whether the row was imported before.
	 * @param exceptTables - The tables a link is never completed to.
	 */
	async remember(
		item: IRepositoryModel,
		rowId: ID,
		source: Record<string, unknown>,
		row: Record<string, unknown>,
		wasImported: boolean,
		exceptTables: readonly string[] = []
	): Promise<void> {
		const { repository } = item;
		for (const column of this.linkColumns(item)) {
			const { propertyName } = column;
			const sourceId = source[propertyName];
			if (!this.isId(sourceId)) {
				continue;
			}
			const written = row[propertyName] ?? null;
			const namesItself = sourceId === source.id;
			if (namesItself && written !== rowId) {
				// Only where this import wrote the row: the tenant can have had one that stands for it.
				await repository.update({ id: rowId, [propertyName]: written ?? IsNull() }, { [propertyName]: rowId });
				continue;
			}
			const table = this.tableOfRow.get(sourceId);
			if (!table || written !== null || exceptTables.includes(table)) {
				continue;
			}
			const mayBeRefused = !!item.isPluginTable && !this.isCleanup;
			const link = { repository, rowId, column, sourceId, wasImported, mayBeRefused };
			this.open(link, this.awaitedTables.get(sourceId) ?? table);
		}
	}

	/**
	 * Hands over the rows that waited for a table, then completes the links that did. A link to a row that was not
	 * imported stays empty.
	 *
	 * @param table - The table whose rows are imported now.
	 * @param write - Writes a row that waited.
	 * @returns The rows that need each other, and those of plugins whose link the database refused.
	 */
	async complete(table: string, write: WriteRow): Promise<IIncompleteRow[]> {
		this.importedTables.add(table);
		const incomplete = await this.handOver(table, write);

		const links = this.openLinks.get(table) ?? [];
		this.openLinks.delete(table);
		for (const link of links) {
			const { sourceId, repository, rowId } = link;
			const awaitedTable = this.awaitedTables.get(sourceId);
			if (awaitedTable) {
				this.open(link, awaitedTable);
				continue;
			}
			const importedId = await this.importedIdOf(sourceId);
			const isRefused = !!importedId && !(await this.writeLink(link, importedId));
			if (isRefused) {
				const reason = `the database refused its link to ${table}`;
				incomplete.push({ table: repository.metadata.tableName, rowId, reason });
			}
		}
		return incomplete;
	}

	/**
	 * Writes the rows that waited for a table, each one after those it needs of them. Answers which ones are left out,
	 * because they need each other and none can come first.
	 */
	private async handOver(table: string, write: WriteRow): Promise<IIncompleteRow[]> {
		let rows = this.waitingRows.get(table) ?? [];
		this.waitingRows.delete(table);
		while (rows.length > 0) {
			const free: IWaitingRow[] = [];
			const blocked: IWaitingRow[] = [];
			for (const waiting of rows) {
				const needed = this.requiredIds(waiting.item, waiting.row);
				const isBlocked = needed.some((sourceId) => this.awaitedTables.get(sourceId) === table);
				if (isBlocked) {
					blocked.push(waiting);
				} else {
					free.push(waiting);
				}
			}
			const isCircle = free.length === 0;
			if (isCircle) {
				blocked.forEach(({ row }) => this.awaitedTables.delete(row.id));
				return blocked.map(({ item, row }) => ({
					table: item.repository.metadata.tableName,
					rowId: row.id,
					reason: 'it needs a row that cannot be without it'
				}));
			}
			free.forEach(({ row }) => this.awaitedTables.delete(row.id));
			for (const { item, row } of free) {
				await write(item, row);
			}
			rows = blocked;
		}
		return [];
	}

	private open(link: IOpenLink, table: string): void {
		const links = this.openLinks.get(table) ?? [];
		links.push(link);
		this.openLinks.set(table, links);
	}

	/** Writes the id a link waited for. Answers whether the database took it. */
	private async writeLink(link: IOpenLink, importedId: ID): Promise<boolean> {
		const { repository, rowId, column, wasImported, mayBeRefused } = link;
		const { propertyName } = column;
		const where: FindOptionsWhere<ObjectLiteral> = { id: rowId };
		if (!wasImported) {
			// Only the gap this import left: the tenant can have had a row that stands for it, with a link of its own.
			where[propertyName] = IsNull();
		}
		try {
			await repository.update(where, { [propertyName]: importedId });
			return true;
		} catch (error) {
			if (!mayBeRefused) {
				throw error;
			}
			return false;
		}
	}

	/** The ids of the other rows a row cannot be without. */
	private requiredIds(item: IRepositoryModel, row: Record<string, unknown>): string[] {
		return this.linkColumns(item)
			.filter(({ isNullable }) => !isNullable)
			.map(({ propertyName }) => row[propertyName])
			.filter((sourceId): sourceId is string => this.isId(sourceId) && sourceId !== row.id);
	}

	/** The table of a row the archive holds, unless that table is imported already. */
	private laterTableOf(sourceId: string): string | undefined {
		const table = this.tableOfRow.get(sourceId);
		const isImported = !!table && this.importedTables.has(table);
		if (isImported) {
			return undefined;
		}
		return table;
	}

	/** Every column that links a row to another one: those of a relation (`equipment.image` too) and the plain ones. */
	private linkColumns(item: IRepositoryModel): ColumnMetadata[] {
		const { repository, foreignKeys = [] } = item;
		const graphColumns = new Set(foreignKeys.map(({ column }) => column));
		const relationColumns = repository.metadata.columns.filter((column) => {
			const isRelation = !!column.relationMetadata || graphColumns.has(column.propertyName);
			return isRelation && !column.isPrimary && !BASE_COLUMNS.includes(column.propertyName);
		});
		return [...relationColumns, ...this.plainColumns(item)];
	}

	/** The columns that hold the id of another row without a relation that says so. */
	private plainColumns({ repository, foreignKeys = [] }: IRepositoryModel): ColumnMetadata[] {
		const mappedElsewhere = new Set([...BASE_COLUMNS, ...foreignKeys.map(({ column }) => column)]);
		return repository.metadata.columns.filter((column) => {
			const isNamedLikeALink = column.propertyName.endsWith('Id');
			const isMappedElsewhere = !!column.relationMetadata || mappedElsewhere.has(column.propertyName);
			return isNamedLikeALink && !column.isPrimary && !isMappedElsewhere;
		});
	}

	private isId(value: unknown): value is string {
		return typeof value === 'string' && UUID.test(value);
	}
}
