import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards, UsePipes } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ID, IOfflineException, IOfflineSyncBatchResult, IPagination, PermissionsEnum } from '@gauzy/contracts';
import { Permissions } from '../shared/decorators';
import { PermissionGuard, TenantPermissionGuard } from '../shared/guards';
import { UUIDValidationPipe, UseValidationPipe } from '../shared/pipes';
import { OfflineExceptionQueryDTO, OfflineSyncBatchDTO, ResolveOfflineExceptionDTO } from './dto';
import { OfflineSyncBatchValidationPipe } from './offline-sync-batch-validation.pipe';
import { OfflineSyncService } from './offline-sync.service';

/**
 * The offline sync over REST: a device uploads what it captured offline, and a supervisor works through the
 * operations that could no longer apply.
 *
 * Every route needs a permission no role holds until an administrator or a feature grants it, and each operation
 * and each exception is checked again against the permissions its kind declares.
 */
@ApiTags('Offline Sync')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.OFFLINE_EXCEPTIONS_VIEW)
@Controller('/offline-sync')
export class OfflineSyncController {
	constructor(private readonly offlineSyncService: OfflineSyncService) {}

	/**
	 * Applies one upload of a device, each operation once and in order.
	 *
	 * @param input The device and the operations it queued.
	 * @returns One answer per operation.
	 */
	@ApiOperation({ summary: 'Apply a batch of offline operations' })
	@ApiResponse({ status: HttpStatus.OK, description: 'One answer per operation' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'VALIDATION_FAILED' })
	@Permissions(PermissionsEnum.OFFLINE_OPERATIONS_SYNC)
	@HttpCode(HttpStatus.OK)
	@Post('/batches')
	@UsePipes(new OfflineSyncBatchValidationPipe())
	async syncBatch(@Body() input: OfflineSyncBatchDTO): Promise<IOfflineSyncBatchResult> {
		return await this.offlineSyncService.syncBatch(input);
	}

	/**
	 * Lists the exceptions of the kinds the caller may resolve, newest first.
	 *
	 * @param query The owner, the status and the page.
	 * @returns One page of exceptions.
	 */
	@ApiOperation({ summary: 'List offline exceptions' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Offline exceptions retrieved' })
	@Permissions(PermissionsEnum.OFFLINE_EXCEPTIONS_VIEW)
	@Get('/exceptions')
	@UseValidationPipe({ transform: true, whitelist: true })
	async findExceptions(@Query() query: OfflineExceptionQueryDTO): Promise<IPagination<IOfflineException>> {
		return await this.offlineSyncService.findExceptions(query);
	}

	/**
	 * Picks one of the choices left for an exception.
	 *
	 * @param id The exception.
	 * @param input The choice.
	 * @returns The resolved exception.
	 */
	@ApiOperation({ summary: 'Resolve an offline exception' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The exception was resolved' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'RESOURCE_NOT_FOUND' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'OFFLINE_EXCEPTION_RESOLVED' })
	@Permissions(PermissionsEnum.OFFLINE_EXCEPTIONS_RESOLVE)
	@HttpCode(HttpStatus.OK)
	@Post('/exceptions/:id/resolve')
	@UseValidationPipe({ whitelist: true })
	async resolveException(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() input: ResolveOfflineExceptionDTO
	): Promise<IOfflineException> {
		return await this.offlineSyncService.resolveException(id, input);
	}
}
