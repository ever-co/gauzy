import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ID, IPagination } from '@gauzy/contracts';
import { FeatureFlag } from '@gauzy/common';
import {
	BulkResult,
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	RequestContext,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminConsolePermissions } from '../admin-console.permissions';
import { InstallationOperatorGuard } from '../common/installation-operator.guard';
import { AdminDeadLettersService } from './admin-dead-letters.service';
import { IAdminDeadLetter, IAdminDeadLetterDetail } from './admin-dead-letters.types';
import {
	AdminDeadLetterDiscardDTO,
	AdminDeadLetterSelectionDTO,
	AdminDeadLettersQueryDTO
} from './dto/admin-dead-letter.dto';

/**
 * The dead letters of the installation: the jobs of every tenant that exhausted their attempts, one letter's payload,
 * and the operator's replay or discard of a selection.
 *
 * Installation routes, guarded as the jobs monitor is: the console feature gates them (404 while it is off for the
 * caller's tenant), `ADMIN_JOBS_MANAGE` names who may use them, reads included, as a payload is shown only to the
 * operator, and the operator guard keeps them for the operator of the installation.
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard, InstallationOperatorGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Permissions(AdminConsolePermissions.ADMIN_JOBS_MANAGE)
@Controller('/admin/dead-letters')
export class AdminDeadLettersController {
	constructor(private readonly deadLetters: AdminDeadLettersService) {}

	@ApiOperation({ summary: 'A page of the dead letters, newest failure first, by queue, job, status and failure.' })
	@Header('Cache-Control', 'no-store')
	@UseValidationPipe({ transform: true, whitelist: true })
	@Get()
	list(@Query() query: AdminDeadLettersQueryDTO): Promise<IPagination<IAdminDeadLetter>> {
		return this.deadLetters.list(query);
	}

	@ApiOperation({ summary: 'One dead letter with its payload and failure detail, secrets masked.' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'JOB_DEAD_LETTER_NOT_FOUND: no such dead letter.' })
	@Header('Cache-Control', 'no-store')
	@Get(':id')
	detail(@Param('id', UUIDValidationPipe) id: ID): Promise<IAdminDeadLetterDetail> {
		return this.deadLetters.findOne(id);
	}

	@ApiOperation({ summary: 'Put each selected dead letter back on its queue, once.' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The letters replayed, and the ones refused with their code.' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'No letter replayed: already replayed or discarded.' })
	@ApiResponse({
		status: HttpStatus.SERVICE_UNAVAILABLE,
		description: 'No letter replayed: the queue is unavailable.'
	})
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true })
	@Post('replay')
	replay(@Body() body: AdminDeadLetterSelectionDTO): Promise<BulkResult<IAdminDeadLetter>> {
		return this.deadLetters.replay(body.ids, RequestContext.currentUserId());
	}

	@ApiOperation({ summary: 'Discard each selected dead letter with the reason; the rows are kept.' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The letters discarded, and the ones refused with their code.' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'No reason was given.' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'No letter discarded: already replayed or discarded.' })
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true })
	@Post('discard')
	discard(@Body() body: AdminDeadLetterDiscardDTO): Promise<BulkResult<IAdminDeadLetter>> {
		return this.deadLetters.discard(body.ids, body.reason, RequestContext.currentUserId());
	}
}
