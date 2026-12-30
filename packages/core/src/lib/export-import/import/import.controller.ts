import { Controller, HttpStatus, Post, Body, UseGuards, UseInterceptors, Logger } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { CommandBus } from '@nestjs/cqrs';
import { ImportStatusEnum, ImportTypeEnum, PermissionsEnum, UploadedFile } from '@gauzy/contracts';
import { ImportService } from './import.service';
import { generateImportArchiveFileName } from './import-archive-file-name';
import { IMPORT_ARCHIVE_LIMITS } from './import-archive-extract';
import { RequestContext } from '../../core/context';
import { archiveUploadFileFilter, FileStorage, UploadedFileStorage } from '../../core/file-storage';
import { LazyFileInterceptor } from '../../core/interceptors/lazy-file-interceptor';
import { PermissionGuard, TenantPermissionGuard } from '../../shared/guards';
import { Permissions } from '../../shared/decorators';
import { ImportHistoryCreateCommand } from '../import-history';
import * as path from 'node:path';

/**
 * 🛑 Granted by `IMPORT_ADD` alone. An import writes rows into every table of the tenant, which is the import
 * capability; `ALL_ORG_EDIT`, which used to grant it too (`@Permissions` is any-of), edits organizations.
 */
@ApiTags('Import')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.IMPORT_ADD)
@Controller('/import')
export class ImportController {
	private readonly logger = new Logger(ImportController.name);

	constructor(private readonly _importService: ImportService, private readonly _commandBus: CommandBus) {}

	/**
	 *
	 * @param param0
	 * @param file
	 * @returns
	 */
	@UseInterceptors(
		LazyFileInterceptor('file', {
			// Chosen for each upload: the import and the later download read the archive from the tenant's own storage
			storage: () =>
				new FileStorage().storage({
					dest: path.join('import'),
					prefix: 'import',
					// An unguessable dotfile name: the archive is a tenant dump that is kept for re-download
					// through an authorized route, never at a public URL. See generateImportArchiveFileName().
					filename: () => generateImportArchiveFileName()
				}),
			// The import format is a ZIP of CSVs; the local provider keeps the client's extension and
			// the file lands under /public, so anything else is refused before it is stored.
			fileFilter: archiveUploadFileFilter,
			// One archive, of bounded size: it is read into memory whole before it is unpacked.
			limits: { fileSize: IMPORT_ARCHIVE_LIMITS.maxArchiveBytes, files: 1 }
		})
	)
	@ApiOperation({ summary: 'Imports templates records.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found tables'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@Post()
	async parse(@Body() { importType }, @UploadedFileStorage() file: UploadedFile) {
		const { key, originalname, size } = file;
		const history = {
			file: originalname,
			path: key,
			size: size,
			tenantId: RequestContext.currentTenantId()
		};

		/**
		 * 🛑 The extraction directory belongs to THIS request and is removed in the `finally`.
		 *
		 * It used to be a field on the singleton `ImportService`, always resolving to the same
		 * `<assetPublicPath>/import/csv` path: concurrent imports read one another's CSVs, and the
		 * cleanup sat inside the `try` so a failed import left a full tenant dump readable at
		 * `GET /public/import/csv/<table>.csv` with no authentication at all (GHSA-g235-c4fm-4fc7).
		 */
		let extractPath: string;

		try {
			extractPath = await this._importService.createExtractDirectory();
			const refusedRows = await this._importService.unzipAndParse(
				extractPath,
				key,
				importType === ImportTypeEnum.CLEAN
			);
			await this._importService.addCurrentUserToImportedOrganizations(extractPath);

			// The rest of the archive is in, but whoever imports it has to know that it is not all of it.
			let status = ImportStatusEnum.SUCCESS;
			if (refusedRows) {
				status = ImportStatusEnum.FAILED;
			}
			return await this._commandBus.execute(
				new ImportHistoryCreateCommand({
					...history,
					status
				})
			);
		} catch (error) {
			this.logger.error('Error while importing tenant data', error?.stack ?? String(error));
			return await this._commandBus.execute(
				new ImportHistoryCreateCommand({
					...history,
					status: ImportStatusEnum.FAILED
				})
			);
		} finally {
			// Only the extraction directory is removed. The uploaded archive is kept on purpose: the
			// Import page re-downloads it through the authorized `GET /import/history/:id/download`.
			await this._importService.removeExtractedFiles(extractPath);
		}
	}
}
