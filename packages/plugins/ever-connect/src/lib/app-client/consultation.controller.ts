import {
	BadRequestException,
	Body,
	Controller,
	ForbiddenException,
	Get,
	Header,
	HttpCode,
	Inject,
	NotFoundException,
	Optional,
	Post,
	Query,
	Req,
	ServiceUnavailableException,
	UseGuards,
	HttpException
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, IsUUID, Length } from 'class-validator';
import type { Request } from 'express';
import { type ICompanyConsultation, PermissionsEnum } from '@gauzy/contracts';
import { PermissionGuard, Permissions, TenantPermissionGuard } from '@gauzy/core';
import { EVER_CONNECT_FETCH } from '../ever-connect.constants';
import { EverConnectOperatorService } from '../ever-connect-operator.service';
import { organizationScope, type OrganizationScope, type RequestWithUser } from '../ever-connect-request';
import { EverConnectStore } from '../ever-connect.store';
import { EverConnectEnabledGuard } from '../guards/ever-connect-operator.guard';
import { consult, currentGrant, type ConsultationSettings } from './consultation';

export const CONSULTATION_SETTINGS = Symbol('CONSULTATION_SETTINGS');

class ConsultationDto {
	@ApiProperty({ maxLength: 4000 })
	@IsString()
	@Length(1, 4000)
	question: string;

	@ApiProperty({ format: 'uuid' })
	@IsUUID()
	requestId: string;
}

@ApiTags('Ever Platform')
@ApiBearerAuth()
@UseGuards(EverConnectEnabledGuard, TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.AI_CHAT_ACCESS)
@Controller('/ever-connect/company-consultation')
export class ConsultationController {
	private readonly active = new Set<string>();
	constructor(
		private readonly store: EverConnectStore,
		private readonly operator: EverConnectOperatorService,
		@Inject(CONSULTATION_SETTINGS) private readonly settings: ConsultationSettings,
		@Optional() @Inject(EVER_CONNECT_FETCH) private readonly send?: typeof fetch
	) {}

	private async scope(req: RequestWithUser & Request, organizationId?: string) {
		const scope = await organizationScope(req, organizationId, this.store, this.operator);
		const selected = req.headers['organization-id'];
		const tenant = req.headers['tenant-id'];
		if ((selected && selected !== scope.organizationId) || (tenant && tenant !== scope.tenantId)) {
			throw new ForbiddenException();
		}
		return scope;
	}

	private async grant(scope: OrganizationScope) {
		const { tenantId, organizationId, userId } = scope;
		const [connection, link, memberId] = await Promise.all([
			this.store.connection(),
			this.store.linkOf(tenantId, organizationId),
			this.store.consultationMember(tenantId, organizationId, userId)
		]);
		if (
			!memberId ||
			connection.status !== 'connected' ||
			!connection.platformInstanceId ||
			!link ||
			link.status !== 'linked' ||
			link.tenantId !== tenantId ||
			link.organizationId !== organizationId
		) {
			throw new NotFoundException();
		}
		return currentGrant(this.settings, {
			tenantId,
			organizationId,
			memberId,
			instanceId: connection.platformInstanceId,
			linkId: link.linkId
		});
	}

	@Get()
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		summary: 'Check the current membership and local consultation approval without contacting another service'
	})
	async available(@Req() req: RequestWithUser & Request, @Query('organizationId') organizationId?: string) {
		const scope = await this.scope(req, organizationId);
		try {
			await this.grant(scope);
			return { available: true };
		} catch {
			return { available: false };
		}
	}

	@Post()
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'Ask one question and return the approved answer with its evidence' })
	@ApiBody({ type: ConsultationDto })
	async ask(
		@Req() req: RequestWithUser & Request,
		@Query('organizationId') organizationId: string,
		@Body() body: ConsultationDto
	): Promise<ICompanyConsultation> {
		const scope = await this.scope(req, organizationId);
		if (
			!body ||
			Object.keys(body).some((key) => !['question', 'requestId'].includes(key)) ||
			typeof body.question !== 'string' ||
			!body.question.trim() ||
			body.question.length > 4000 ||
			typeof body.requestId !== 'string' ||
			!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(body.requestId)
		) {
			throw new BadRequestException();
		}
		const closed = new AbortController();
		const key = JSON.stringify([scope.tenantId, scope.organizationId, scope.userId]);
		if (this.active.has(key) || this.active.size >= 32) throw new HttpException('consultation_busy', 429);
		this.active.add(key);
		const abort = () => closed.abort();
		req.res?.once('close', abort);
		try {
			return await consult(
				() => this.grant(scope),
				body.question.trim(),
				body.requestId,
				this.send,
				AbortSignal.any([closed.signal, AbortSignal.timeout(8000)])
			);
		} catch {
			// Do not return or log upstream errors, questions, credentials or evidence.
			throw new ServiceUnavailableException('company_consultation_unavailable');
		} finally {
			this.active.delete(key);
			req.res?.off('close', abort);
		}
	}
}
