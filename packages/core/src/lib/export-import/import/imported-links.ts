import * as csv from 'csv-parser';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { IsNull, ObjectLiteral, Repository } from 'typeorm';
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
	/** What the column holds until then: nothing, or where it takes no empty value a placeholder or its present link. */
	placeholder: string | null;
	/** Whether the import goes on when the database refuses the link, as it does for a row of a plugin. */
	mayBeRefused: boolean;
}

/** A row whose link the database refused. */
export interface IRefusedLink {
	table: string;
	rowId: ID;
}

/** The id a row of the archive got in the importing tenant, or `undefined` while it is not imported. */
export type ImportedIdLookup = (sourceId: string, table?: string) => Promise<ID | undefined>;

/** Takes back the row of a table that matches the conditions, when this import wrote it. */
export type TakeBackRow = (repository: Repository<ObjectLiteral>, where: { id: ID }) => Promise<void>;

/**
 * The links between the rows of one archive.
 *
 * An imported row gets an id of its own, so every id it holds has to follow. The relations an entity declares are
 * mapped by the graph. Many entities of the plugins hold an id in a plain column instead (`inbox_item_recipient`
 * names its inbox item that way), and any link can name a row that is imported later (a reply comes before its
 * message). This class maps the first and completes the second.
 */
export class ImportedLinks {
	private readonly openLinks = new Map<string, IOpenLink[]>();
	private readonly placeholders = new Set<unknown>();
	/** The links of rows an earlier import wrote, which they keep until the new ones can be completed. */
	private readonly presentLinks = new Set<unknown>();
	private readonly importedTables = new Set<string>();

	/**
	 * @param tableOfRow - The table of each row in the archive, by the row's id.
	 * @param importedIdOf - Finds the new id of a row that is already imported.
	 * @param takeBack - Removes a row that was written before the row it needs turned out to be left out.
	 * @param isCleanup - Whether the tenant's rows were wiped first. No refusal is passed over then.
	 */
	constructor(
		private readonly tableOfRow: ReadonlyMap<string, string>,
		private readonly importedIdOf: ImportedIdLookup,
		private readonly takeBack: TakeBackRow,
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
	 * Maps the ids a row holds in plain columns. One that belongs to a row further down is left empty until
	 * {@link complete}, or gets a placeholder where the column takes no empty value: the id of the archive can belong to
	 * a row of another tenant on this server. A row that was imported before keeps the link it has instead. An id the
	 * archive does not hold stays as it is.
	 *
	 * @param item - The table being imported.
	 * @param row - The mapped row, changed in place.
	 * @param rowSourceId - The id the archive gives the row.
	 * @returns Whether the row can be written: not when it needs a row of the archive that was left out.
	 */
	async mapPlainColumns(
		item: IRepositoryModel,
		row: Record<string, unknown>,
		rowSourceId?: string
	): Promise<boolean> {
		for (const column of this.plainColumns(item)) {
			const sourceId = row[column.propertyName];
			if (!this.isId(sourceId)) {
				continue;
			}
			const importedId = await this.importedIdOf(sourceId);
			const table = this.tableOfRow.get(sourceId);
			if (importedId) {
				row[column.propertyName] = importedId;
			} else if (table && column.isNullable) {
				row[column.propertyName] = null;
			} else if (table && this.importedTables.has(table)) {
				return false;
			} else if (table) {
				const presentLink = await this.presentLink(item, rowSourceId, column);
				row[column.propertyName] = presentLink ?? this.placeholder();
			}
		}
		return true;
	}

	/**
	 * Remembers the links of a written row whose other end is not imported yet.
	 *
	 * @param item - The table being imported.
	 * @param rowId - The id the row got.
	 * @param source - The row as the archive states it.
	 * @param row - The row as it was written.
	 * @param exceptTables - The tables a link is never completed to.
	 */
	remember(
		item: IRepositoryModel,
		rowId: ID,
		source: Record<string, unknown>,
		row: Record<string, unknown>,
		exceptTables: readonly string[] = []
	): void {
		for (const column of this.linkColumns(item)) {
			const sourceId = source[column.propertyName];
			if (!this.isId(sourceId)) {
				continue;
			}
			const table = this.tableOfRow.get(sourceId);
			const written = row[column.propertyName] ?? null;
			const isOpen = written === null || this.placeholders.has(written) || this.presentLinks.has(written);
			if (!table || !isOpen || exceptTables.includes(table)) {
				continue;
			}
			const links = this.openLinks.get(table) ?? [];
			links.push({
				repository: item.repository,
				rowId,
				column,
				sourceId,
				placeholder: written as string | null,
				mayBeRefused: !!item.isPluginTable && !this.isCleanup
			});
			this.openLinks.set(table, links);
		}
	}

	/**
	 * Completes the links that waited for a table. A link to a row that was not imported stays empty, and a row that
	 * cannot be without it is taken back.
	 *
	 * @param table - The table whose rows are imported now.
	 * @returns The rows of plugins whose link the database refused.
	 */
	async complete(table: string): Promise<IRefusedLink[]> {
		const links = this.openLinks.get(table) ?? [];
		this.openLinks.delete(table);
		this.importedTables.add(table);
		const refused: IRefusedLink[] = [];
		for (const link of links) {
			const importedId = await this.importedIdOf(link.sourceId, table);
			const isCompleted = !!importedId && (await this.write(link, importedId));
			if (isCompleted) {
				continue;
			}
			if (importedId) {
				refused.push({ table: link.repository.metadata.tableName, rowId: link.rowId });
			}
			if (this.placeholders.has(link.placeholder)) {
				await this.takeBack(link.repository, this.gapOf(link));
			}
		}
		return refused;
	}

	/** Writes the id a link waited for. Answers whether the database took it. */
	private async write(link: IOpenLink, importedId: ID): Promise<boolean> {
		try {
			await link.repository.update(this.gapOf(link), { [link.column.propertyName]: importedId });
			return true;
		} catch (error) {
			if (!link.mayBeRefused) {
				throw error;
			}
			return false;
		}
	}

	/** Only the gap this import left: a row the tenant already had keeps the link it has. */
	private gapOf({ rowId, column, placeholder }: IOpenLink): { id: ID } {
		return { id: rowId, [column.propertyName]: placeholder ?? IsNull() };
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

	/** The link a row holds that an earlier import wrote, or `undefined` for a new row. */
	private async presentLink(
		{ repository }: IRepositoryModel,
		rowSourceId: string | undefined,
		{ propertyName }: ColumnMetadata
	): Promise<unknown> {
		const rowId = rowSourceId && (await this.importedIdOf(rowSourceId, repository.metadata.tableName));
		if (!rowId) {
			return undefined;
		}
		const row = await repository.findOne({
			where: { id: rowId },
			select: { id: true, [propertyName]: true },
			loadEagerRelations: false
		});
		const link = row?.[propertyName] ?? undefined;
		if (link) {
			this.presentLinks.add(link);
		}
		return link;
	}

	private placeholder(): string {
		const id = uuidv4();
		this.placeholders.add(id);
		return id;
	}

	private isId(value: unknown): value is string {
		return typeof value === 'string' && UUID.test(value);
	}
}
