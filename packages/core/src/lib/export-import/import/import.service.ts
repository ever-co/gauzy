import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { IsNull, ObjectLiteral, Raw, Repository } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { RelationMetadata } from 'typeorm/metadata/RelationMetadata';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as csv from 'csv-parser';
import * as path from 'node:path';
import * as chalk from 'chalk';
import { EntityManager as MikroOrmEntityManager } from '@mikro-orm/knex';
import { canInviteWithRole, ID, IRole, IWarehouse, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { convertToDatetime, getORMType, MultiORMEnum } from '../../core/utils';
import { FileStorage } from '../../core/file-storage';
import { readStorageFileAsBuffer } from '../../core/file-storage/helpers/stored-file-content';
import { Organization } from '../../core/entities/internal';
import { RequestContext } from '../../core/context';
import {
	isInstallationOperator,
	isOperatorOnlyTenantSetting,
	keepingOperatorOnlySettings
} from '../../tenant/tenant-setting/operator-only-tenant-settings';
import {
	hasSingleLocationOwner,
	SINGLE_LOCATION_OWNER_MESSAGE
} from '../../warehouse/single-location-owner.constraint';
import { ExportEntityClass, getExportRedactedProperties } from '../export-redact.decorator';
import { fromArchiveCell, isLostCell } from '../archive-cells';
import { fromSpreadsheetSafeCsvRow } from '../spreadsheet-safe-row';
import { usesSpreadsheetSafeCells, usesStructuredCells } from '../export-manifest';
import { ImportEntityFieldMapOrCreateCommand } from './commands';
import { extractImportArchive, IMPORT_ARCHIVE_LIMITS } from './import-archive-extract';
import { ImportedLinks } from './imported-links';
import { ImportRecordFindOrFailCommand, ImportRecordUpdateOrCreateCommand } from '../import-record';
import {
	mikroOrmClosureRebuildRunner,
	PRODUCT_CATEGORY_TABLE,
	ProductCategoryClosureRebuild,
	typeOrmClosureRebuildRunner
} from './product-category-closure-rebuild';
import {
	IColumnRelationMetadata,
	IForeignKey,
	IRepositoryModel,
	RepositoriesService
} from '../repositories/repositories.service';

/**
 * The column a row of a shared table the platform seeds is recognized by in another instance's archive, where its id is
 * not this instance's (see {@link ImportService.findSharedRow}).
 */
const SHARED_TABLE_NATURAL_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
	country: ['isoCode'],
	currency: ['isoCode'],
	feature: ['code'],
	language: ['code'],
	report: ['slug'],
	report_category: ['name']
});

/** The table of the links records carry: to a URL, or to another record. */
const RESOURCE_LINK_TABLE = 'resource_link';

/** The table of the tenant's settings, some of whose rows only the installation operator may write. */
const TENANT_SETTING_TABLE = 'tenant_setting';

/** The table of the stock locations, whose owner and path an archive does not state freely. */
const WAREHOUSE_TABLE = 'warehouse';

/** The table of the permissions each role holds, which an archive writes only as the role-permission API would. */
const ROLE_PERMISSION_TABLE = 'role_permission';

/**
 * The relations of a `role_permission` row. An archive states its role and tenant by the `roleId` and `tenantId`
 * columns, which are mapped and judged; a relation of the same name is not, so it is never written from an archive.
 */
const ROLE_PERMISSION_RELATIONS: readonly string[] = Object.freeze(['role', 'tenant']);

/**
 * The tables whose clean-up removes the permissions of the SUPER_ADMIN and ADMIN roles: the permissions themselves,
 * and the roles, whose delete cascades to their permissions.
 */
const ROLE_PERMISSION_CLEANUP_TABLES: readonly string[] = Object.freeze(['role', ROLE_PERMISSION_TABLE]);

/** The tenant's roles, which an archive writes only as `POST`/`PUT /roles` would: a platform role is never written. */
const ROLE_TABLE = 'role';

/**
 * The relations of a `role` row an archive never writes: the role's tenant is the `tenantId` column, which is mapped,
 * and its permissions are the `role_permission` rows, which are judged one by one.
 */
const ROLE_RELATIONS: readonly string[] = Object.freeze(['tenant', 'rolePermissions']);

/**
 * The tables whose rows hold a role a person signs in with: a user, and an invitation, whose accept-invite token
 * registers a user with its role. An archive writes them only with a role the importer could grant through the API.
 */
const USER_TABLE = 'user';
const INVITE_TABLE = 'invite';

/**
 * The permissions each of those tables is written with through the API, any of them: `POST /user` takes
 * `ORG_USERS_EDIT`, `POST /invite/emails` `ORG_INVITE_EDIT` or `ORG_TEAM_ADD`.
 */
const ROLE_HOLDER_PERMISSIONS: Readonly<Record<string, readonly PermissionsEnum[]>> = Object.freeze({
	[USER_TABLE]: [PermissionsEnum.ORG_USERS_EDIT],
	[INVITE_TABLE]: [PermissionsEnum.ORG_INVITE_EDIT, PermissionsEnum.ORG_TEAM_ADD]
});

/**
 * The relations of a user or invitation row. An archive states their role and tenant by the `roleId` and `tenantId`
 * columns, which are mapped and judged; a relation of the same name is not, so it is never written from an archive
 * (TypeORM writes a bare id given for a many-to-one relation as its foreign key).
 */
const ROLE_HOLDER_RELATIONS: readonly string[] = Object.freeze(['role', 'tenant']);

/**
 * The tables of {@link ROLE_HOLDER_PERMISSIONS} a clean import may wipe only for a SUPER_ADMIN. The clean-up deletes
 * every row of the tenant, a SUPER_ADMIN's user and invitations included, and the import writes back only the rows
 * within the importer's role ceiling, by an importer holding the table's permission: an ADMIN's clean import of a bare
 * `user.csv` deleted every user of the tenant and restored none above ADMIN, and a header-only `invite.csv` deleted
 * every invitation for an importer holding no invite permission at all.
 */
const ROLE_HOLDER_CLEANUP_TABLES: readonly string[] = Object.freeze([USER_TABLE, INVITE_TABLE]);

/**
 * Unique keys a table declares as a unique INDEX (`@ColumnIndex(..., { unique: true })`) rather than a `@Unique`
 * constraint. The repository graph reads constraints only, so such a table had no key to match an archive row on:
 * the upsert's conditions were empty and every row was created afresh. `role_permission` holds each permission of a
 * role once (`IDX_role_permission_unique`: tenant, role, permission); the tenant is added by
 * {@link ImportService.uniqueKeyConditions}.
 */
const UNIQUE_INDEX_KEYS: Readonly<Record<string, readonly (readonly string[])[]>> = Object.freeze({
	[ROLE_PERMISSION_TABLE]: [['roleId', 'permission']]
});

/** A UUID, the only id a shared table's row can have: anything else is not looked up as an id. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** {@link ImportService.importRoleAs}: the archive's `role` row is written as any other row. */
const WRITE_ROW = Symbol('write');

/** {@link ImportService.importRoleAs}: the archive's `role` row is skipped, neither written nor mapped. */
const SKIP_ROW = Symbol('skip');

/**
 * Whether a role name is a platform role's: a `RolesEnum` value, compared case-insensitively and ignoring surrounding
 * spaces, the rule `RoleService.isReservedName` applies to `POST`/`PUT /roles`.
 */
function isPlatformRoleName(name: unknown): name is string {
	return typeof name === 'string' && (Object.values(RolesEnum) as string[]).includes(name.trim().toUpperCase());
}

@Injectable()
export class ImportService {
	private readonly logger = new Logger(ImportService.name);

	/**
	 * The export/import repository graph, built once.
	 *
	 * Derived from `RepositoriesService`'s module-init state, never from the request, so a single
	 * shared copy is correct. The per-request state that used to live beside it — `_dirname` and
	 * `_extractPath` — is not, and is threaded explicitly instead (see {@link createExtractDirectory}).
	 */
	private repositories: Promise<IRepositoryModel[]> | null = null;

	constructor(private readonly commandBus: CommandBus, private repositoriesService: RepositoriesService) {}

	/**
	 * Builds (once) and returns the repository graph to import into.
	 */
	private async getRepositories(): Promise<IRepositoryModel[]> {
		if (!this.repositories) {
			// Do not cache a rejection: a transient failure must not poison every later request.
			this.repositories = this.repositoriesService.buildRepositoriesRelationsGraph().catch((error) => {
				this.repositories = null;
				throw error;
			});
		}
		return this.repositories;
	}

	/**
	 * Creates a private, per-request directory to extract an uploaded archive into.
	 *
	 * 🛑 Two defects are closed here. Every import used to extract into ONE fixed directory,
	 * `<assetPublicPath>/import/csv`, derived from a field on this singleton service — so two
	 * tenants importing at the same time read each other's CSVs, and tenant A's import inserted
	 * tenant B's rows under tenant A's id (GHSA-g235-c4fm-4fc7). That directory is also served
	 * unauthenticated by `ServeStaticModule` at `/public/`, so `GET /public/import/csv/user.csv`
	 * returned the business data of whoever was importing — permanently, after any import that threw
	 * before the cleanup step. `os.tmpdir()` is outside the served tree and unique per call.
	 *
	 * @returns Absolute path of the new, empty extraction directory.
	 */
	public async createExtractDirectory(): Promise<string> {
		// `mkdtemp` creates the directory owner-only (0700) on POSIX, so other local users of a shared
		// `/tmp` cannot read the extracted CSVs; the controller removes it in a `finally`.
		return await fsp.mkdtemp(path.join(os.tmpdir(), 'gauzy-import-'));
	}

	/**
	 * Removes one request's extraction directory. Best effort; never throws.
	 *
	 * @param extractPath - The directory returned by {@link createExtractDirectory}.
	 */
	public async removeExtractedFiles(extractPath: string): Promise<void> {
		// Refuse an empty path outright rather than turning a recursive delete loose on a default.
		if (!extractPath || typeof extractPath !== 'string') {
			return;
		}
		try {
			await fsp.rm(extractPath, { recursive: true, force: true });
		} catch (error) {
			this.logger.error(`Failed to remove import extraction directory ${extractPath}`, error?.stack);
		}
	}

	/**
	 * Extracts the uploaded archive into this request's own directory, then imports it.
	 *
	 * @param extractPath - This request's extraction directory.
	 * @param filePath - Storage key of the uploaded archive.
	 * @param cleanup - Whether to wipe the tenant's existing rows first (`ImportTypeEnum.CLEAN`).
	 */
	public async unzipAndParse(extractPath: string, filePath: string, cleanup: boolean = false): Promise<number> {
		// The S3-family providers return the SDK's body stream, not a Buffer: read the archive's bytes (bounded by the
		// upload limit). A missing or unreadable archive fails here with the storage key, not as "not a ZIP archive".
		const file = await readStorageFileAsBuffer(new FileStorage().getProvider(), filePath, {
			maxBytes: IMPORT_ARCHIVE_LIMITS.maxArchiveBytes
		});
		await extractImportArchive(file, extractPath);
		return await this.parse(extractPath, cleanup);
	}

	/**
	 * Imports the tables of an extracted archive.
	 *
	 * @param extractPath - The folder of the extracted archive.
	 * @param cleanup - Whether to wipe the tenant's existing rows first.
	 * @returns How many rows of plugin tables the database refused. They are left out, and the rest is imported.
	 */
	async parse(extractPath: string, cleanup: boolean = false): Promise<number> {
		let refusedRows = 0;
		/**
		 * Can only run in a particular order
		 */
		const tenantId = RequestContext.currentTenantId();
		// Before anything is removed: a refused clean import must leave the tenant as it was.
		if (cleanup) {
			this.assertMayCleanUp(extractPath);
		}
		const repositories = await this.getRepositories();
		// Only an archive this server wrote carries the escape, so only such an archive is decoded: a
		// legacy dump, a filled-in `/export/template` or an externally built CSV set would otherwise
		// lose a legitimate leading apostrophe from a value such as `'=notes` (GHSA-7xp5-j564-4752).
		const decodeCells = await usesSpreadsheetSafeCells(extractPath);
		const holdsStructuredCells = await usesStructuredCells(extractPath);
		const tables = repositories.map(({ repository }) => repository.metadata.tableName);
		const links = new ImportedLinks(
			await ImportedLinks.tablesOfRows(extractPath, tables),
			(sourceId, table) => this.importedDestinationId(table, sourceId),
			(repository, where) => this.takeBackRow(repository, where),
			cleanup
		);
		const junctionOwners: IRepositoryModel[] = [];
		for await (const item of repositories) {
			const { repository, isStatic = false, relations = [] } = item;
			const nameFile = repository.metadata.tableName;
			const csvPath = path.join(extractPath, `${nameFile}.csv`);
			const masterTable = repository.metadata.tableName;

			if (!fs.existsSync(csvPath)) {
				console.log(chalk.yellow(`File Does Not Exist, Skipping: ${nameFile}`));
				continue;
			}

			console.log(chalk.magenta(`Importing process start for table: ${masterTable}`));

			await new Promise(async (resolve, reject) => {
				try {
					/**
					 * This will first collect all the data and then insert
					 * If cleanup flag is set then it will also delete current tenant related data from the database table with CASCADE
					 */
					if (cleanup && isStatic !== true && !this.isSharedTable(item)) {
						try {
							if (masterTable === TENANT_SETTING_TABLE) {
								await this.cleanUpTenantSettings(repository, tenantId);
							} else {
								let sql = `DELETE FROM "${masterTable}" WHERE "${masterTable}"."tenantId" = '${tenantId}'`;
								await repository.query(sql);
							}
							console.log(chalk.yellow(`Clean up processing for table: ${masterTable}`));
						} catch (error) {
							console.log(chalk.red(`Failed to clean up process for table: ${masterTable}`), error);
							reject(error);
						}
					}

					let results = [];
					const stream = fs.createReadStream(csvPath, 'utf8').pipe(csv());
					stream.on('data', (data) => {
						// Undo the spreadsheet formula escape the export adds (GHSA-7xp5-j564-4752).
						results.push(decodeCells ? fromSpreadsheetSafeCsvRow(data) : data);
					});
					stream.on('error', (error) => {
						console.log(chalk.red(`Failed to parse CSV for table: ${masterTable}`), error);
						reject(error);
					});
					stream.on('end', async () => {
						results = results.filter(isNotEmpty);
						try {
							for await (const data of results) {
								if (!isNotEmpty(data) || !(await this.mayImportRow(item, data))) {
									continue;
								}
								const sourceId = data['id'];
								try {
									await this.migrateImportEntityRecord(item, data, links, holdsStructuredCells);
								} catch (error) {
									// The rows of the platform's own tables carry the others, so the first refusal stops
									// the import. So it does after a clean-up: what is still there must not be wiped.
									if (!item.isPluginTable || cleanup) {
										throw error;
									}
									refusedRows++;
									this.logger.error(`Left out ${masterTable} ${sourceId}: the database refused the row.`);
								}
							}
							console.log(chalk.green(`Success to inserts data for table: ${masterTable}`));
						} catch (error) {
							console.log(chalk.red(`Failed to inserts data for table: ${masterTable}`), error);
							reject(error);
						}
						resolve(true);
					});
				} catch (error) {
					console.log(chalk.red(`Failed to read file for table: ${masterTable}`), error);
					reject(error);
				}
			});

			for (const { table, rowId } of await links.complete(masterTable)) {
				refusedRows++;
				this.logger.error(`Left out the link of ${table} ${rowId} to ${masterTable}: the database refused it.`);
			}

			// The category tree's closure is derived from `parentId`, and the rows above were written
			// without it — see `rebuildProductCategoryClosure`.
			if (masterTable === PRODUCT_CATEGORY_TABLE) {
				await this.rebuildProductCategoryClosure(tenantId);
			}

			// A shared table's own junctions (the integration catalogue's types, ...) are shared too: never written.
			if (isNotEmpty(relations) && !this.isSharedTable(item)) {
				junctionOwners.push(item);
			}
		}

		// A junction row links two master tables, so both must be imported first: `tag_task` names
		// tags, and tags are imported after tasks.
		for (const item of junctionOwners) {
			await this.parseRelationalTables(extractPath, item, cleanup, decodeCells);
		}

		return refusedRows;
	}

	/**
	 * Imports the junction tables of one entity.
	 *
	 * Each row is written between the destination ids of its two ends. A row with an end that was not
	 * imported for the tenant is skipped. Run it once every master table is imported.
	 *
	 * @param extractPath - This request's extraction directory.
	 * @param entity - The entity whose junction tables to read.
	 * @param cleanup - Whether the tenant's existing rows were wiped first.
	 * @param decodeCells - Whether the archive is a marked Gauzy export whose cells carry the
	 * spreadsheet-formula escape. Resolved from the archive manifest when the caller does not say.
	 */
	async parseRelationalTables(
		extractPath: string,
		entity: IRepositoryModel,
		cleanup: boolean = false,
		decodeCells?: boolean
	) {
		const decode = decodeCells ?? (await usesSpreadsheetSafeCells(extractPath));
		const { relations } = entity;
		for await (const item of relations) {
			const { joinTableName } = item;
			const csvPath = path.join(extractPath, `${joinTableName}.csv`);

			if (!fs.existsSync(csvPath)) {
				console.log(chalk.yellow(`File Does Not Exist, Skipping: ${joinTableName}`));
				continue;
			}

			console.log(chalk.magenta(`Importing process start for table: ${joinTableName}`));

			await new Promise(async (resolve, reject) => {
				try {
					let results = [];
					const stream = fs.createReadStream(csvPath, 'utf8').pipe(csv());
					stream.on('data', (data) => {
						// Undo the spreadsheet formula escape the export adds (GHSA-7xp5-j564-4752).
						results.push(decode ? fromSpreadsheetSafeCsvRow(data) : data);
					});
					stream.on('error', (error) => {
						console.log(chalk.red(`Failed to parse CSV for table: ${joinTableName}`), error);
						reject(error);
					});
					stream.on('end', async () => {
						results = results.filter(isNotEmpty);

						// `orIgnore` hides whether a pair was new, so the count is of rows linked, new or already there.
						let linked = 0;
						let skipped = 0;
						for await (const data of results) {
							try {
								if (isNotEmpty(data)) {
									const fields = await this.mapRelationFields(item, data);
									const row = Object.fromEntries(
										item.foreignKeys.map(({ column }) => [column, fields[column]])
									);
									// An end with no import record for this tenant maps to undefined: nothing to link.
									if (item.foreignKeys.some(({ column }) => !isNotEmpty(row[column]))) {
										skipped++;
										continue;
									}
									// `orIgnore` lets a merge re-import of the same archive pass the composite primary key.
									await entity.repository.manager
										.createQueryBuilder()
										.insert()
										.into(joinTableName)
										.values(row)
										.orIgnore()
										.execute();
									linked++;
								}
							} catch (error) {
								console.log(chalk.red(`Failed to inserts data for table: ${joinTableName}`), error);
								return reject(error);
							}
						}
						this.logger.log(
							`Imported junction table ${joinTableName}: ${linked} rows linked (new or already present), ${skipped} skipped with an end not imported`
						);
						resolve(true);
					});
				} catch (error) {
					console.log(chalk.red(`Failed to read file for table: ${joinTableName}`, error));
					reject(error);
				}
			});
		}
	}

	/**
	 * Rebuilds the importing tenant's category-tree closure, once `product_category` is imported.
	 *
	 * The rows reach the table through the generic path above — one repository write per CSV row — and
	 * never through `ProductCategoryService`, which is what keeps `product_category_closure` in step with
	 * `parentId` on every other write. So an imported category had no pair naming its parent or any
	 * ancestor: at most its self-pair, where TypeORM's closure executor wrote the row (it reads the `parent`
	 * relation, never `parentId`), and not even that where no ORM closure strategy did. Every descendant
	 * read, and the cycle guard that reads the same pairs, saw each imported category as a tree of one,
	 * and a re-import that moved a category left the pairs of its old ancestors behind.
	 *
	 * The tenant's pairs are therefore derived again from `parentId` — the level-by-level rebuild of
	 * `1791000000555`, narrowed to this tenant (see {@link ProductCategoryClosureRebuild}) — in one
	 * transaction on the active ORM's own manager, so no tree read sees the pairs half-written and a
	 * failure leaves the previous pairs in place.
	 *
	 * @param tenantId The importing tenant.
	 */
	public async rebuildProductCategoryClosure(tenantId: ID | null): Promise<void> {
		if (getORMType() === MultiORMEnum.MikroORM) {
			const em = this.repositoriesService.mikroOrmProductCategoryRepository.getEntityManager() as MikroOrmEntityManager;

			await em.transactional((transactional) =>
				new ProductCategoryClosureRebuild(
					mikroOrmClosureRebuildRunner(transactional as MikroOrmEntityManager)
				).rebuild(tenantId)
			);

			return;
		}

		await this.repositoriesService.typeOrmProductCategoryRepository.manager.transaction((manager) =>
			new ProductCategoryClosureRebuild(typeOrmClosureRebuildRunner(manager)).rebuild(tenantId)
		);
	}

	/*
	 * Map static tables import record before insert data
	 */
	async migrateImportEntityRecord(
		item: IRepositoryModel,
		entity: any,
		links?: ImportedLinks,
		holdsStructuredCells = false
	): Promise<any> {
		const { repository } = item;
		const masterTable = repository.metadata.tableName;

		return await new Promise(async (resolve, reject) => {
			try {
				const source = JSON.parse(JSON.stringify(entity));
				// The lookup reads the mapped row: the archive's tenant and foreign keys are the source ids.
				const mapped = await this.mapFields(item, entity, holdsStructuredCells);
				await this.mapNamedRelations(item, mapped);
				const hasItsRows = (await links?.mapPlainColumns(item, mapped, source.id)) ?? true;
				if (!hasItsRows) {
					this.logger.warn(`Skipped ${masterTable} ${source.id}: the row it belongs to was not imported.`);
					return resolve(true);
				}
				// A role's permission is written only as the role-permission API would write it, judged on the mapped
				// row: its role is then the importing tenant's. The role and tenant relations are dropped first, so the
				// columns judged are the only statement of them that reaches the save.
				if (masterTable === ROLE_PERMISSION_TABLE) {
					for (const relation of ROLE_PERMISSION_RELATIONS) {
						delete mapped[relation];
					}
					if (!(await this.mayImportRolePermission(mapped, source.id))) {
						return resolve(true);
					}
				}
				// A role is written only as the role API would write it. A platform role (SUPER_ADMIN, ADMIN, ...) is
				// never written by anyone but a SUPER_ADMIN: its archive row is only mapped to the tenant's own role
				// of that name, and only when the importer could grant that role.
				if (masterTable === ROLE_TABLE) {
					const role = await this.importRoleAs(mapped, source.id);
					if (role === SKIP_ROW) {
						return resolve(true);
					}
					if (role !== WRITE_ROW) {
						await this.mappedImportRecord(item, role, source);
						return resolve(true);
					}
				}
				// A user's or an invitation's role is held to the importer's own, as the user and invite APIs hold it.
				if (masterTable === USER_TABLE || masterTable === INVITE_TABLE) {
					for (const relation of ROLE_HOLDER_RELATIONS) {
						delete mapped[relation];
					}
					if (!(await this.mayImportRoleHolder(item, mapped, source.id))) {
						return resolve(true);
					}
				}
				if (masterTable === WAREHOUSE_TABLE) {
					this.holdLocationRules(mapped);
				}
				if (await this.lacksRequiredSecret(item, mapped, source.id)) {
					this.logger.warn(`Skipped ${masterTable} ${source.id}: an export leaves out the secret it needs.`);
					return resolve(true);
				}
				// A shared table's row is never written: its id is only mapped to the row that already exists.
				const isShared = this.isSharedTable(item);
				const uniqueKeys = await this.uniqueKeysOf(item, source.id);
				const destination = isShared
					? await this.findSharedRow(item, mapped, source.id)
					: await this.commandBus.execute(
							new ImportEntityFieldMapOrCreateCommand(
								repository,
								this.uniqueKeyConditions(item, mapped, uniqueKeys),
								mapped,
								source.id
							)
						);
				if (destination) {
					await this.mappedImportRecord(item, destination, source);
				}
				if (destination && !isShared) {
					// A role is judged with the row that holds it, so it is never added to the row afterwards.
					links?.remember(item, destination.id, source, mapped, [ROLE_TABLE]);
				}
				resolve(true);
			} catch (error) {
				console.log(chalk.red(`Failed to migrate import entity data for table: ${masterTable}`), error, entity);
				reject(error);
			}
		});
	}

	/**
	 * Whether a row cannot be written because the export left out a secret the table requires: the token of a chat
	 * webhook, the hash of a license key. Neither works without it, and the database refuses the row, which stopped the
	 * whole import. A row that was imported before keeps the secret it has.
	 *
	 * @param item - The table being imported.
	 * @param row - The mapped row.
	 * @param sourceId - The row's id in the archive.
	 */
	private async lacksRequiredSecret(
		item: IRepositoryModel,
		row: Record<string, unknown>,
		sourceId: unknown
	): Promise<boolean> {
		const { metadata } = item.repository;
		const secrets = [...getExportRedactedProperties(metadata.target as ExportEntityClass)];
		const isMissing = secrets.some(([property, mark]) => {
			const column = metadata.findColumnWithPropertyName(property);
			const isRequired = !!column && !column.isNullable && column.default === undefined;
			return !!mark.blank && isRequired && !isNotEmpty(row[property]);
		});
		return isMissing && !(await this.importedDestinationId(metadata.tableName, sourceId));
	}

	/**
	 * Holds a mapped stock location to the rules its columns state.
	 *
	 * It has one owner at most, which PostgreSQL and SQLite check themselves and MySQL cannot. A row that names an owner
	 * states both columns, so the location does not keep the other owner an earlier import gave it.
	 *
	 * Its path repeats the ids of the archive, and an imported row gets an id of its own: the archive's path is left out.
	 *
	 * @param row - The mapped row, changed in place.
	 */
	private holdLocationRules(row: Partial<IWarehouse>): void {
		if (!hasSingleLocationOwner(row)) {
			throw new BadRequestException(SINGLE_LOCATION_OWNER_MESSAGE);
		}
		if (row.ownerContactId || row.ownerVendorId) {
			row.ownerContactId = row.ownerContactId || null;
			row.ownerVendorId = row.ownerVendorId || null;
		}
		delete row.path;
	}

	/**
	 * Whether an archive row may be written.
	 *
	 * A link between two records is not: the import gives every record a new id and does not follow the two ids the
	 * link consists of, so it would name records of the exporting tenant. Links to a URL are imported.
	 *
	 * A `tenant_setting` row only the installation operator may write
	 * (`operator-only-tenant-settings.ts`: an organization's Documents storage limit) is skipped for anyone else, as
	 * `POST /tenant-setting/dynamic` refuses it: an archive must not set or lift the limit.
	 *
	 * The row it would be written over counts too. An archive row whose id an earlier import mapped is saved over that
	 * row ({@link ImportEntityFieldMapOrCreateCommand}), name included, so an ordinary name on the source id of an
	 * imported limit row renamed the limit away, and Documents fell back to the deployment default, which may be no
	 * limit at all.
	 *
	 * @param item - The table being imported.
	 * @param row - The archive row, as read (its `id` is still the archive's).
	 */
	private async mayImportRow(item: IRepositoryModel, row: Record<string, unknown>): Promise<boolean> {
		const table = item.repository.metadata.tableName;
		if (table === RESOURCE_LINK_TABLE && isNotEmpty(row?.['targetEntityId'])) {
			this.logger.warn(`Skipped the link ${String(row['id'])}: a link between two records is not imported.`);
			return false;
		}
		if (table !== TENANT_SETTING_TABLE || isInstallationOperator()) {
			return true;
		}
		if (isOperatorOnlyTenantSetting(row?.['name'])) {
			this.logger.warn(
				`Skipped the tenant setting ${String(row['name'])}: only the installation's operator sets it.`
			);
			return false;
		}
		const overwritten = await this.importedDestinationName(item.repository, row?.['id']);
		if (isOperatorOnlyTenantSetting(overwritten)) {
			this.logger.warn(
				`Skipped the tenant setting ${String(row['name'])}: an earlier import mapped it to ${String(
					overwritten
				)}, which only the installation's operator sets.`
			);
			return false;
		}
		return true;
	}

	/**
	 * The name of the `tenant_setting` row an earlier import of this tenant mapped an archive id to, which is the row
	 * that archive row would be saved over, or `undefined` when the id was never imported.
	 *
	 * @param repository - The `tenant_setting` repository.
	 * @param sourceId - The row's id in the archive.
	 */
	private async importedDestinationName(repository: Repository<any>, sourceId: unknown): Promise<unknown> {
		const destinationId = await this.importedDestinationId(TENANT_SETTING_TABLE, sourceId);
		if (!destinationId) {
			return undefined;
		}
		// Trashed rows too: the save reaches the row by its id whether or not it is soft-deleted.
		const destination = await repository.findOne({
			where: { id: destinationId },
			select: { id: true, name: true },
			withDeleted: true
		});
		return destination?.name;
	}

	/**
	 * The row of this tenant an earlier import mapped an archive id to, which is the row that archive row would be
	 * saved over ({@link ImportEntityFieldMapOrCreateCommand}), or `undefined` when the id was never imported.
	 *
	 * @param entityType - The table, or `undefined` for a row of any table: an id names one row only.
	 * @param sourceId - The row's id in the archive.
	 */
	private async importedDestinationId(entityType: string | undefined, sourceId: unknown): Promise<ID | undefined> {
		if (!isNotEmpty(sourceId)) {
			return undefined;
		}
		try {
			const found = await this.commandBus.execute(
				new ImportRecordFindOrFailCommand({
					tenantId: RequestContext.currentTenantId(),
					sourceId: sourceId as ID,
					...(entityType && { entityType })
				})
			);
			return (found?.success ? found.record?.destinationId : undefined) || undefined;
		} catch {
			// No import record: the import creates a new row rather than saving over one.
			return undefined;
		}
	}

	/**
	 * Whether an archive's `role_permission` row may be written: only as `POST`/`PUT /role-permissions` would write it.
	 *
	 * The import wrote these rows like any other, without the rules of the role-permission API, so an archive (a
	 * hand-built ZIP is accepted) handed an ADMIN or a custom role `SUPER_ADMIN_EDIT`, `GLOBAL_SETTING`,
	 * `PAYMENT_PROVIDERS_EDIT`, ... which the importing ADMIN does not hold, and the role could then be given to a user
	 * they control. The API refuses that (ever-co/ever-gauzy#11232), and refuses an ADMIN any change to the
	 * permissions of the SUPER_ADMIN and ADMIN roles (SEC-A-07). The same rules now decide here, on the row as it will
	 * stand:
	 *
	 * - a SUPER_ADMIN is bounded by neither, as the grant ceiling leaves it unbounded: it is the tenant's top role, and
	 *   restoring its own archive (a clean import wipes the tenant's roles and their permissions) must keep working;
	 * - anyone else writes a role's permissions only as an ADMIN holding `CHANGE_ROLES_PERMISSIONS`, only for a role of
	 *   the tenant below ADMIN, never over a row of the SUPER_ADMIN or ADMIN roles an earlier import mapped the archive
	 *   id to, and never enabling a permission they do not hold themselves.
	 *
	 * A row refused is skipped, as an operator-only tenant setting is ({@link mayImportRow}); the rest of the archive
	 * is imported.
	 *
	 * @param row - The archive row after {@link mapFields}: its tenant is the importer's and its role the role of this
	 * tenant an earlier import of the archive's roles mapped it to (`undefined` when none did).
	 * @param sourceId - The row's id in the archive.
	 */
	private async mayImportRolePermission(row: Record<string, unknown>, sourceId: unknown): Promise<boolean> {
		if (RequestContext.hasRole(RolesEnum.SUPER_ADMIN)) {
			return true;
		}

		const skip = (reason: string): boolean => {
			this.logger.warn(`Skipped the role permission ${String(row?.['permission'])}: ${reason}.`);
			return false;
		};

		if (
			!RequestContext.hasRole(RolesEnum.ADMIN) ||
			!RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)
		) {
			return skip(
				'only a SUPER_ADMIN, or an ADMIN holding CHANGE_ROLES_PERMISSIONS, changes the permissions of a role'
			);
		}

		const tenantId = RequestContext.currentTenantId();
		const changeable = (role: Pick<IRole, 'name'> | null | undefined): boolean =>
			!!role?.name && role.name !== RolesEnum.SUPER_ADMIN && role.name !== RolesEnum.ADMIN;

		// The row an earlier import mapped this archive id to is saved over: its current role is held to the rule too.
		const destinationId = await this.importedDestinationId(ROLE_PERMISSION_TABLE, sourceId);
		const overwritten = destinationId
			? await this.repositoriesService.typeOrmRolePermissionRepository.findOne({
					where: { id: destinationId, tenantId },
					relations: { role: true },
					withDeleted: true
				})
			: null;
		if (overwritten && !changeable(overwritten.role)) {
			return skip(`it would be saved over a permission of the ${overwritten.role?.name ?? 'unknown'} role`);
		}

		// The role the row will name, never looked up without an id: TypeORM drops an undefined key, matching any role.
		// The stored role stands only when the row states none: a role the archive names but this tenant does not map
		// is written as null, which the save would refuse after the stored role had been judged in its place.
		const roleId = 'roleId' in (row ?? {}) ? (row['roleId'] as ID) : overwritten?.roleId;
		const role = isNotEmpty(roleId)
			? await this.repositoriesService.typeOrmRoleRepository.findOne({ where: { id: roleId, tenantId } })
			: null;
		if (!role) {
			return skip('its role is not a role of this tenant');
		}
		if (!changeable(role)) {
			return skip(`the permissions of the ${role.name} role are not an ADMIN's to change`);
		}

		// Enabling a permission is held to the grant ceiling; anything but an explicit off is read as enabling.
		const permission = 'permission' in (row ?? {}) ? row['permission'] : overwritten?.permission;
		const enabled = 'enabled' in (row ?? {}) ? row['enabled'] : overwritten?.enabled;
		const grants = enabled !== false && enabled !== null && enabled !== undefined;
		if (grants && (!isNotEmpty(permission) || !RequestContext.hasPermission(permission as PermissionsEnum))) {
			return skip('it would grant a permission the importer does not hold');
		}

		return true;
	}

	/**
	 * Whether the importer could grant a role through the API: their own level or lower, the ceiling invitations use
	 * (`canInviteWithRole`, ever-co/ever-gauzy#11318). Only a SUPER_ADMIN grants SUPER_ADMIN, only an ADMIN or a
	 * SUPER_ADMIN grants ADMIN or a role the tenant created, and an importer holding a role the tenant created counts
	 * as the lowest level. The importer's role is the one loaded for this request, not the access token's.
	 *
	 * @param roleName - The role's name as stored.
	 */
	private mayGrantRole(roleName: string | null | undefined): boolean {
		return canInviteWithRole(RequestContext.currentRoleName(), roleName);
	}

	/**
	 * How an archive's `role` row is imported: as `POST`/`PUT /roles` would write it.
	 *
	 * A role's name is an authorization identity: `RoleGuard`, `RequestContext.hasRole` and the permission rules read
	 * it, not the role's id. The import wrote these rows like any other, and the table has no unique key the import
	 * could match on, so a hand-built `role.csv` row named `SUPER_ADMIN` created a second role of that name in the
	 * tenant, and a `user.csv` row naming it created a user, with a password hash of the importer's choosing, whom
	 * every guard took for a SUPER_ADMIN. The role API refuses a platform role name, the rename of a platform role and
	 * a change of `isSystem` (R7-01), and takes `CHANGE_ROLES_PERMISSIONS`. The same rules now decide here:
	 *
	 * - a SUPER_ADMIN's row is written as before: restoring their own archive must keep working;
	 * - anyone else never writes `isSystem` or the role's relations, and never writes a platform role. An archive row
	 *   named after one is mapped to the tenant's own role of that name, without writing it, when the importer could
	 *   grant that role, so the archive's users and invitations still find it; otherwise it is skipped, so nothing
	 *   later in the archive can name it;
	 * - a role the tenant created is written only by an importer holding `CHANGE_ROLES_PERMISSIONS` who could grant it
	 *   (an ADMIN), and never over a platform role an earlier import mapped the archive id to.
	 *
	 * @param row - The archive row after {@link mapFields}.
	 * @param sourceId - The row's id in the archive.
	 * @returns {@link WRITE_ROW} to write the row, {@link SKIP_ROW} to skip it, or the tenant's role to map it to.
	 */
	private async importRoleAs(
		row: Record<string, unknown>,
		sourceId: unknown
	): Promise<typeof WRITE_ROW | typeof SKIP_ROW | IRole> {
		if (RequestContext.hasRole(RolesEnum.SUPER_ADMIN)) {
			return WRITE_ROW;
		}

		const skip = (reason: string): typeof SKIP_ROW => {
			this.logger.warn(`Skipped the role ${String(row?.['name'])}: ${reason}.`);
			return SKIP_ROW;
		};

		// Whether a role is a system role is not a caller's to set (`RoleService.update`), and the relations are
		// stated by the columns judged here.
		delete row['isSystem'];
		for (const relation of ROLE_RELATIONS) {
			delete row[relation];
		}

		const tenantId = RequestContext.currentTenantId();

		// The role an earlier import mapped this archive id to is saved over: it is held to the rule too.
		const destinationId = await this.importedDestinationId(ROLE_TABLE, sourceId);
		const overwritten = destinationId
			? await this.repositoriesService.typeOrmRoleRepository.findOne({
					where: { id: destinationId, tenantId },
					withDeleted: true
				})
			: null;

		const name = 'name' in row ? row['name'] : overwritten?.name;

		if (isPlatformRoleName(name)) {
			// Never written: the archive's id is mapped to the tenant's own role of that name, as an export of this
			// tenant carries it, and only when the importer could grant it.
			const own = await this.repositoriesService.typeOrmRoleRepository.findOne({
				where: { tenantId, name: name.trim().toUpperCase() }
			});
			if (!own) {
				return skip('it is a platform role this tenant does not have, which only a SUPER_ADMIN creates');
			}
			if (!this.mayGrantRole(own.name)) {
				return skip(`the ${own.name} role is above the importer's own`);
			}
			return own;
		}

		if (overwritten && (overwritten.isSystem || isPlatformRoleName(overwritten.name))) {
			return skip(`it would be saved over the ${overwritten.name} role, a platform role`);
		}
		if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_ROLES_PERMISSIONS)) {
			return skip('only an importer holding CHANGE_ROLES_PERMISSIONS creates or changes a role');
		}
		if (!isNotEmpty(name) || !this.mayGrantRole(String(name))) {
			return skip('a role the tenant created takes a tenant admin to create, which the importer is not');
		}
		return WRITE_ROW;
	}

	/**
	 * Whether an archive's `user` or `invite` row may be written: only with a role the importer could grant through
	 * the API, by an importer holding the permission the API takes for that table.
	 *
	 * Both rows let someone sign in with their role: a user row carries the password hash (a hand-built archive states
	 * one of the importer's choosing), and an invitation the token `POST /invite/accept` registers a user with. The
	 * import wrote both like any other row, so an ADMIN (`IMPORT_ADD`) could create a SUPER_ADMIN user with a known
	 * password, give an existing user the SUPER_ADMIN role, or save over the SUPER_ADMIN user's own row (its hash and
	 * e-mail included) through the archive id an earlier import had mapped to it. The user and invite APIs hold the
	 * role to the caller's own; the same rule now decides here, on the row as it will stand:
	 *
	 * - a SUPER_ADMIN is unbounded, as before: restoring their own archive must keep working;
	 * - anyone else writes the row only holding {@link ROLE_HOLDER_PERMISSIONS}, only with a role of this tenant they
	 *   could grant ({@link mayGrantRole}), and never over a row whose stored role they could not grant. They do not
	 *   change their own role either, as `PUT /user/:id` refuses;
	 * - an invitation is held to the account its e-mail already has, too: `POST /invite/accept` signs the invitee into
	 *   the tenant's user of that address, tokens and all, instead of registering one. The archive states both the
	 *   e-mail and the code or token, so an allowed role on an invitation addressed to a SUPER_ADMIN's e-mail signed
	 *   the importer in as that SUPER_ADMIN. The e-mail the row will hold (the stored one when the row states none)
	 *   must not be the address of a user whose role the importer could not grant.
	 *
	 * A refused row is skipped with a warning, password hash and all; the rest of the archive is imported. A row within
	 * the ceiling keeps the hash it states: the importer could have set that user's password through the API.
	 *
	 * @param item - The table being imported (`user` or `invite`).
	 * @param row - The archive row after {@link mapFields}: its tenant is the importer's and its role the role of this
	 * tenant an earlier import of the archive's roles mapped it to (`null` when none did).
	 * @param sourceId - The row's id in the archive.
	 */
	private async mayImportRoleHolder(
		item: IRepositoryModel,
		row: Record<string, unknown>,
		sourceId: unknown
	): Promise<boolean> {
		if (RequestContext.hasRole(RolesEnum.SUPER_ADMIN)) {
			return true;
		}

		const { repository } = item;
		const table = repository.metadata.tableName;
		const skip = (reason: string): boolean => {
			this.logger.warn(`Skipped the ${table} row ${String(sourceId ?? '')}: ${reason}.`);
			return false;
		};

		const permissions = ROLE_HOLDER_PERMISSIONS[table] ?? [];
		if (!permissions.some((permission) => RequestContext.hasPermission(permission))) {
			return skip(`writing it through the API takes ${permissions.join(' or ')}`);
		}

		const tenantId = RequestContext.currentTenantId();

		// The row an earlier import mapped this archive id to is saved over: its stored role is held to the rule too.
		const destinationId = await this.importedDestinationId(table, sourceId);
		const overwritten: { id?: ID; roleId?: ID; email?: string; role?: Pick<IRole, 'name'> } | null = destinationId
			? await repository.findOne({
					where: { id: destinationId, tenantId },
					relations: { role: true },
					withDeleted: true
				})
			: null;
		if (overwritten && !this.mayGrantRole(overwritten.role?.name)) {
			return skip(`it would be saved over a ${table} holding the ${overwritten.role?.name ?? 'unknown'} role`);
		}

		// The role the row will hold, never looked up without an id: TypeORM drops an undefined key, matching any role.
		// The stored role stands only when the row states none; a role the archive names but this tenant does not map
		// is written as null.
		const roleId = 'roleId' in (row ?? {}) ? (row['roleId'] as ID) : overwritten?.roleId;
		if (table === USER_TABLE && overwritten && String(overwritten.id) === String(RequestContext.currentUserId())) {
			if (String(roleId) !== String(overwritten.roleId)) {
				return skip("it would change the importer's own role");
			}
		}
		const role = isNotEmpty(roleId)
			? await this.repositoriesService.typeOrmRoleRepository.findOne({ where: { id: roleId, tenantId } })
			: null;
		if (!role) {
			return skip('its role is not a role of this tenant');
		}
		if (!this.mayGrantRole(role.name)) {
			return skip(`the ${role.name} role is above the importer's own`);
		}

		if (table === INVITE_TABLE) {
			const email = 'email' in (row ?? {}) ? row['email'] : overwritten?.email;
			const account = await this.accountAboveCeiling(email, tenantId);
			if (account) {
				return skip(`accepting it signs in the user of its e-mail, who holds the ${account} role`);
			}
		}
		return true;
	}

	/**
	 * The role of a user of this tenant with the given e-mail that the importer could not grant: the account an
	 * invitation to that address would sign its invitee into.
	 *
	 * The address is compared case-insensitively, as MySQL's collation compares it on the accept path, and soft-deleted
	 * users count, as a restore brings them back.
	 *
	 * @param email - The e-mail an invitation will hold.
	 * @param tenantId - The importing tenant.
	 * @returns The role's name (`'no'` for a user holding none), or `null` when no such user has the address.
	 */
	private async accountAboveCeiling(email: unknown, tenantId: ID): Promise<string | null> {
		if (typeof email !== 'string' || !email.trim()) {
			return null;
		}
		const { typeOrmUserRepository } = this.repositoriesService;
		const users: { role?: Pick<IRole, 'name'> | null }[] = await typeOrmUserRepository.find({
			where: { tenantId, email: Raw((alias) => `LOWER(${alias}) = LOWER(:email)`, { email: email.trim() }) },
			relations: { role: true },
			withDeleted: true
		});
		const above = users.find((user) => !this.mayGrantRole(user.role?.name));
		return above ? (above.role?.name ?? 'no') : null;
	}

	/**
	 * Refuses a clean import that would wipe rows the importer cannot write back, unless the caller is a SUPER_ADMIN.
	 *
	 * A clean import deletes the tenant's rows of every table the archive carries before it writes the archive's rows;
	 * a header-only CSV is enough. Two groups of tables are refused to anyone else:
	 *
	 * - `role_permission`, and `role`, whose delete cascades to it: that removes the permissions of the SUPER_ADMIN and
	 *   ADMIN roles as well, and {@link mayImportRolePermission} lets only a SUPER_ADMIN write those back, so an ADMIN
	 *   restoring even an unchanged archive left both roles, their own included, without a permission;
	 * - `user` and `invite` ({@link ROLE_HOLDER_CLEANUP_TABLES}): that removes every user and invitation of the
	 *   tenant, a SUPER_ADMIN's included, and {@link mayImportRoleHolder} writes back only those within the importer's
	 *   ceiling, and none for an importer without the table's permission.
	 *
	 * A merge import, or a clean import whose archive carries none of these tables, is not refused.
	 *
	 * @param extractPath - This request's extraction directory.
	 * @throws ForbiddenException when a caller other than a SUPER_ADMIN would clean up one of these tables.
	 */
	private assertMayCleanUp(extractPath: string): void {
		if (RequestContext.hasRole(RolesEnum.SUPER_ADMIN)) {
			return;
		}
		const carried = (tables: readonly string[]) =>
			tables.filter((table) => fs.existsSync(path.join(extractPath, `${table}.csv`)));

		const rolePermissions = carried(ROLE_PERMISSION_CLEANUP_TABLES);
		if (rolePermissions.length > 0) {
			throw new ForbiddenException(
				`Only a SUPER_ADMIN may clean-import ${rolePermissions.join(' and ')}: the clean-up removes the ` +
					'permissions of the SUPER_ADMIN and ADMIN roles, and only a SUPER_ADMIN imports them back. Use a ' +
					'merge import.'
			);
		}

		const roleHolders = carried(ROLE_HOLDER_CLEANUP_TABLES);
		if (roleHolders.length > 0) {
			throw new ForbiddenException(
				`Only a SUPER_ADMIN may clean-import ${roleHolders.join(' and ')}: the clean-up removes every row of ` +
					"the tenant, a SUPER_ADMIN's included, and the import writes back only those within the " +
					"importer's role ceiling. Use a merge import."
			);
		}
	}

	/**
	 * A clean import's wipe of `tenant_setting`: every row of the tenant, soft-deleted ones included, except the rows
	 * only the installation operator may write when someone else imports. Removing such a row would put the deployment
	 * default back, which may be no limit at all.
	 *
	 * @param repository - The `tenant_setting` repository.
	 * @param tenantId - The importing tenant.
	 */
	private async cleanUpTenantSettings(repository: Repository<any>, tenantId: ID | null): Promise<void> {
		if (!tenantId) {
			return;
		}
		await repository.delete(await keepingOperatorOnlySettings(repository, { tenantId }));
	}

	/**
	 * Whether the table holds rows every tenant shares: it has no tenant column. These are the tenants themselves, the
	 * countries, currencies and languages, the features and reports, the integration catalogue and the plugin
	 * marketplace — rows the platform seeds and every tenant reads.
	 *
	 * An archive used to be written into them like into any other table: a row that matched none was created for every
	 * tenant to see, and a row whose id an earlier import had mapped was saved over, so a tenant administrator could add
	 * to or rewrite the integration catalogue, the features or the marketplace of the whole installation by importing.
	 *
	 * @param item - The table being imported.
	 */
	private isSharedTable(item: IRepositoryModel): boolean {
		return !item.repository.metadata.findColumnWithPropertyName('tenantId');
	}

	/**
	 * The existing row a shared table's archive row stands for, or `null`: the row with the same unique key, else the
	 * row with the same id (an archive of this instance), else the row with the same natural key (another instance's,
	 * {@link SHARED_TABLE_NATURAL_KEYS}). Nothing is created or changed; a reference to a row that matches none maps to
	 * nothing, like any other unmapped relation.
	 *
	 * @param item - The shared table being imported.
	 * @param row - The row after {@link mapFields}.
	 * @param sourceId - The row's id in the archive.
	 */
	private async findSharedRow(item: IRepositoryModel, row: Record<string, unknown>, sourceId: unknown) {
		const { repository } = item;
		const naturalKeys = SHARED_TABLE_NATURAL_KEYS[repository.metadata.tableName] ?? [];
		const candidates: Record<string, unknown>[] = [
			...this.uniqueKeyConditions(item, row),
			...(typeof sourceId === 'string' && UUID.test(sourceId) ? [{ id: sourceId }] : []),
			...(naturalKeys.length > 0 && naturalKeys.every((key) => isNotEmpty(row[key]))
				? [Object.fromEntries(naturalKeys.map((key) => [key, row[key]]))]
				: [])
		];
		for (const where of candidates) {
			const existing = await repository.findOne({ where });
			if (existing) {
				return existing;
			}
		}
		return null;
	}

	/**
	 * The unique keys that find the tenant's row an archive row stands for. A row that was imported before is known by its
	 * import record and brought up to date, so its unique indexes are not asked.
	 *
	 * @param item - The table being imported.
	 * @param sourceId - The id the archive gives the row.
	 */
	private async uniqueKeysOf(item: IRepositoryModel, sourceId: string): Promise<string[][]> {
		const { repository, uniqueConstraints = [], uniqueIndexes = [] } = item;
		if (uniqueIndexes.length === 0) {
			return uniqueConstraints;
		}
		const importedId = await this.importedDestinationId(repository.metadata.tableName, sourceId);
		if (importedId) {
			return uniqueConstraints;
		}
		return [...uniqueConstraints, ...uniqueIndexes];
	}

	/**
	 * One condition per unique constraint of the table, each matching every column of the constraint
	 * within the importing tenant. A constraint with an empty column is skipped: a null never collides,
	 * and an undefined key would be dropped from the query and match any row.
	 *
	 * @param item - The table being imported.
	 * @param row - The row after {@link mapFields}.
	 * @param uniqueKeys - The columns of each unique key to match.
	 */
	private uniqueKeyConditions(
		item: IRepositoryModel,
		row: Record<string, unknown>,
		uniqueKeys: string[][] = item.uniqueConstraints ?? []
	): Record<string, unknown>[] {
		const { repository } = item;
		const isTenantScoped = !!repository.metadata.findColumnWithPropertyName('tenantId');
		const where: Record<string, unknown>[] = [];
		for (const columns of [...uniqueKeys, ...(UNIQUE_INDEX_KEYS[repository.metadata.tableName] ?? [])]) {
			if (columns.some((column) => row[column] === null || row[column] === undefined)) {
				continue;
			}
			const condition: Record<string, unknown> = isTenantScoped ? { tenantId: row['tenantId'] ?? IsNull() } : {};
			for (const column of columns) {
				condition[column] = row[column];
			}
			where.push(condition);
		}
		return where;
	}

	/*
	 * Map import record after find or insert data.
	 *
	 * A row the archive gives no id is not mapped: no other archive row can name it, and the mapping's `sourceId` is a
	 * required column, so writing one failed the import after the row itself was saved.
	 */
	async mappedImportRecord(item: IRepositoryModel, destination: any, row: any): Promise<any> {
		const { repository } = item;
		const entityType = repository.metadata.tableName;

		return await new Promise(async (resolve, reject) => {
			try {
				if (destination && isNotEmpty(row?.id)) {
					await this.commandBus.execute(
						new ImportRecordUpdateOrCreateCommand({
							tenantId: RequestContext.currentTenantId(),
							sourceId: row.id,
							destinationId: destination.id,
							entityType
						})
					);
				}
				resolve(true);
			} catch (error) {
				console.log(chalk.red(`Failed to map import record for table: ${entityType}`), error);
				reject(error);
			}
		});
	}

	/*
	 * Map tenant & organization base fields here
	 * Notice: Please add timestamp field here if missing
	 */
	async mapFields(item: IRepositoryModel, data: any, holdsStructuredCells = false) {
		if ('id' in data && isNotEmpty(data['id'])) {
			delete data['id'];
		}
		// An empty or missing tenantId would save the row without a tenant, where every tenant reads it
		// as a platform default, so any table with the column gets the importer's tenant.
		const hasTenantColumn = !!item.repository.metadata.findColumnWithPropertyName('tenantId');
		if (hasTenantColumn || ('tenantId' in data && isNotEmpty(data['tenantId']))) {
			data['tenantId'] = RequestContext.currentTenantId();
		}
		if ('organizationId' in data && isNotEmpty(data['organizationId'])) {
			try {
				const organization = await this.repositoriesService.typeOrmOrganizationRepository.findOneByOrFail({
					id: data['organizationId'],
					tenantId: RequestContext.currentTenantId()
				});
				data['organizationId'] = organization ? organization.id : IsNull().value;
			} catch (error) {
				const { record } = await this.commandBus.execute(
					new ImportRecordFindOrFailCommand({
						tenantId: RequestContext.currentTenantId(),
						sourceId: data['organizationId'],
						entityType: this.repositoriesService.typeOrmOrganizationRepository.metadata.tableName
					})
				);
				data['organizationId'] = record ? record.destinationId : IsNull().value;
			}
		}
		return await this.mapTimeStampsFields(item, await this.mapRelationFields(item, data), holdsStructuredCells);
	}

	/*
	 * Map timestamps fields here
	 */
	async mapTimeStampsFields(item: IRepositoryModel, data: any, holdsStructuredCells = false) {
		const { repository } = item;
		for await (const column of repository.metadata.columns as ColumnMetadata[]) {
			const { propertyName, type } = column;
			if (`${propertyName}` in data) {
				const structured = holdsStructuredCells && fromArchiveCell(column, data[propertyName]);
				const isStructured = holdsStructuredCells && structured !== undefined;
				if (isStructured) {
					data[propertyName] = structured;
					continue;
				}
				if (isLostCell(column, data[propertyName])) {
					delete data[propertyName];
					continue;
				}
				if (isNotEmpty(data[`${propertyName}`])) {
					if (type.valueOf() === Date || type === 'datetime' || type === 'timestamp') {
						data[`${propertyName}`] = convertToDatetime(data[`${propertyName}`]);
					} else if (data[`${propertyName}`] === 'true') {
						data[`${propertyName}`] = true;
					} else if (data[`${propertyName}`] === 'false') {
						data[`${propertyName}`] = false;
					}
				} else {
					data[`${propertyName}`] = null;
				}
			}
		}
		return data;
	}

	/**
	 * Removes a row this import wrote that cannot have the link it needs, with the record of its import.
	 *
	 * @param repository - The repository of the row's table.
	 * @param where - The row, by its id and the placeholder it still holds.
	 */
	private async takeBackRow(repository: Repository<ObjectLiteral>, where: { id: ID }): Promise<void> {
		const isWrittenHere = await repository.existsBy(where);
		if (!isWrittenHere) {
			return;
		}
		const entityType = repository.metadata.tableName;
		const tenantId = RequestContext.currentTenantId();
		await repository.delete(where);
		await this.repositoriesService.typeOrmImportRecordRepository.delete({
			tenantId,
			entityType,
			destinationId: where.id
		});
		this.logger.warn(`Took back ${entityType} ${where.id}: it cannot be without the row it belongs to.`);
	}

	/**
	 * Helper function to map a list of foreign key relations.
	 * It uses the ImportRecordFindOrFailCommand to resolve destination IDs from source IDs (cdv files).
	 *
	 * @param data - The current row of CSV data being processed.
	 * @param relationSet - An array of relation definitions containing column name and  referenced repository.
	 */
	private async mapRelationSet(data: any, relationSet: IForeignKey[]): Promise<void> {
		for await (const { column, repository } of relationSet) {
			if (data[column]) {
				const { record } = await this.commandBus.execute(
					new ImportRecordFindOrFailCommand({
						tenantId: RequestContext.currentTenantId(),
						sourceId: data[column],
						entityType: repository.metadata.tableName
					})
				);
				data[column] = record ? record.destinationId : IsNull().value;
			}
		}
	}

	/**
	 * Holds the relations an archive row names by themselves to the importing tenant. TypeORM writes a bare id given for
	 * a relation as its foreign key, over the column of that key, so a row whose `tenantId` was mapped was still written
	 * into the tenant its `tenant` named, and a `project` linked it to a project of any tenant.
	 *
	 * A relation whose key has a column of its own is stated by that column, which {@link mapFields} maps, so its name is
	 * dropped: an export writes the column. A relation without one (`equipment.image`) is exported under its name, so its
	 * value is mapped as the key it is.
	 *
	 * @param item - The table being imported.
	 * @param row - The row after {@link mapFields}.
	 */
	private async mapNamedRelations(item: IRepositoryModel, row: Record<string, unknown>): Promise<void> {
		const { relations = [] } = item.repository.metadata;
		for (const relation of relations) {
			const name = relation.propertyName;
			if (!(name in row)) {
				continue;
			}
			const isItsOwnColumn = relation.joinColumns.some((column) => column.propertyName === name);
			if (!isItsOwnColumn) {
				delete row[name];
			} else if (isNotEmpty(row[name])) {
				row[name] = await this.relatedRowId(item, relation, row[name]);
			}
		}
	}

	/**
	 * The row a relation's value stands for, within the importing tenant: the one an earlier row of the archive was
	 * imported as, else the tenant's own row (or a row every tenant shares) of that id, else `null`.
	 */
	private async relatedRowId(item: IRepositoryModel, relation: RelationMetadata, value: unknown): Promise<ID | null> {
		const target = relation.inverseEntityMetadata;
		const importedId = await this.importedDestinationId(target.tableName, value);
		if (importedId) {
			return importedId;
		}
		if (typeof value !== 'string' || !UUID.test(value)) {
			return null;
		}
		const where: Record<string, unknown> = { id: value };
		if (target.findColumnWithPropertyName('tenantId')) {
			where['tenantId'] = RequestContext.currentTenantId();
		}
		const own = await item.repository.manager.getRepository(target.target).findOne({ where });
		return own?.['id'] ?? null;
	}

	/*
	 * Map relation fields here
	 */
	async mapRelationFields(item: IRepositoryModel | IColumnRelationMetadata<any>, data: any): Promise<any> {
		return await new Promise(async (resolve, reject) => {
			try {
				const { foreignKeys = [], isCheckRelation = false } = item;

				// Map base entity relations fields
				await this.mapRelationSet(data, this.repositoriesService.baseEntityRelationFields);

				// Other entity relation fields
				if (isCheckRelation && isNotEmpty(foreignKeys)) {
					await this.mapRelationSet(data, foreignKeys);
				}

				resolve(data);
			} catch (error) {
				console.log(chalk.red('Failed to map relation entity before insert'), error);
				reject(error);
			}
		});
	}

	public async addCurrentUserToImportedOrganizations(extractPath: string) {
		const userId = RequestContext.currentUserId();

		const organizationsCsvPath = path.join(extractPath, 'organization.csv');
		const decodeCells = await usesSpreadsheetSafeCells(extractPath);

		return new Promise(async (resolve, reject) => {
			const results: Organization[] = [];
			const stream = fs.createReadStream(organizationsCsvPath, 'utf8').pipe(csv());
			stream.on('data', (data) => {
				// Undo the spreadsheet formula escape the export adds (GHSA-7xp5-j564-4752).
				if (isNotEmpty(data)) results.push(decodeCells ? fromSpreadsheetSafeCsvRow(data) : data);
			});
			stream.on('error', (error) => {
				console.log(chalk.red(`Failed to parse CSV for table: organization`), error);
				reject(error);
			});
			stream.on('end', async () => {
				try {
					for await (const organizationId of results.map((el) => el.id)) {
						const { record } = await this.commandBus.execute(
							new ImportRecordFindOrFailCommand({
								tenantId: RequestContext.currentTenantId(),
								sourceId: organizationId,
								entityType: this.repositoriesService.typeOrmOrganizationRepository.metadata.tableName
							})
						);

						if (!record || !record['destinationId']) continue;

						const isAlreadyIn = await this.repositoriesService.typeOrmUserOrganizationRepository.findOne({
							where: {
								userId,
								organizationId: record['destinationId']
							}
						});

						if (isAlreadyIn) continue;

						await this.repositoriesService.typeOrmUserOrganizationRepository.save({
							userId,
							organizationId: record['destinationId'],
							tenantId: RequestContext.currentTenantId()
						});
					}
				} catch (error) {
					console.log(chalk.red('Failed to add the current user to imported organization', error));
					reject(error);
				}
				resolve(true);
			});
		});
	}
}
