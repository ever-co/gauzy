import {
	BadRequestException,
	Body,
	Controller,
	ConflictException,
	ForbiddenException,
	Get,
	Header,
	HttpCode,
	Inject,
	NotFoundException,
	Optional,
	Post,
	Put,
	Query,
	Req,
	ServiceUnavailableException,
	UseGuards,
	HttpException
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import {
	ArrayMaxSize,
	ArrayUnique,
	IsArray,
	IsBoolean,
	IsIn,
	IsInt,
	IsString,
	IsUUID,
	Length,
	Matches,
	Min
} from 'class-validator';
import type { Request } from 'express';
import { type ICompanyConsultation, type ICompanyProfileSelection, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PermissionGuard, Permissions, RequestContext, RoleGuard, Roles, TenantPermissionGuard } from '@gauzy/core';
import { EVER_CONNECT_FETCH } from '../ever-connect.constants';
import { EverConnectOperatorService } from '../ever-connect-operator.service';
import { organizationScope, type OrganizationScope, type RequestWithUser } from '../ever-connect-request';
import { EverConnectStore } from '../ever-connect.store';
import { EverConnectEnabledGuard, roleNameOf } from '../guards/ever-connect-operator.guard';
import {
	approvedTitle,
	companyProfiles,
	consult,
	currentGrant,
	DeniedApproval,
	StaleApproval,
	type ConsultationGrant,
	type ConsultationSettings
} from './consultation';

export const CONSULTATION_SETTINGS = Symbol('CONSULTATION_SETTINGS');

class SelectionDto implements ICompanyProfileSelection {
	@ApiProperty()
	@IsInt()
	@Min(0)
	revision: number;

	@ApiProperty()
	@Matches(/^[a-f0-9]{64}$/)
	policy: string;

	@ApiProperty()
	@IsBoolean()
	enabled: boolean;

	@ApiProperty({ type: [String] })
	@IsArray()
	@ArrayMaxSize(128)
	@ArrayUnique()
	@IsString({ each: true })
	@Length(1, 160, { each: true })
	profiles: string[];
}

class TitleDto {
	@ApiProperty({ enum: ['publish', 'withdraw'] })
	@IsIn(['publish', 'withdraw'])
	action: 'publish' | 'withdraw';

	@ApiProperty()
	@Matches(/^\d{13}\.[a-f0-9]{64}$/)
	approval: string;
}

function isAdmin(req: RequestWithUser) {
	const role = roleNameOf(req.user);
	return (
		(role === RolesEnum.ADMIN || role === RolesEnum.SUPER_ADMIN) &&
		RequestContext.hasPermissions([PermissionsEnum.AI_CHAT_ACCESS, PermissionsEnum.INTEGRATION_EDIT])
	);
}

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
			linkId: link.linkId,
			everOrgId: link.everOrgId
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
			const grant = await this.grant(scope);
			return {
				available: true,
				...(isAdmin(req) && grant.administration ? { profiles: true } : {}),
				...(isAdmin(req) && grant.evidence ? { evidence: true } : {})
			};
		} catch {
			return { available: false };
		}
	}

	private async manage<T>(
		req: RequestWithUser & Request,
		organizationId: string,
		operation: (refresh: () => Promise<ConsultationGrant>) => Promise<T>
	) {
		if (!isAdmin(req)) throw new ForbiddenException();
		const scope = await this.scope(req, organizationId);
		try {
			return await operation(() => this.grant(scope));
		} catch (error) {
			if (error instanceof DeniedApproval) throw new ForbiddenException();
			if (error instanceof StaleApproval) throw new ConflictException('company_approval_changed');
			throw new ServiceUnavailableException('company_consultation_unavailable');
		}
	}

	@Get('profiles')
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'List approved company profiles and the current application selection' })
	profiles(@Req() req: RequestWithUser & Request, @Query('organizationId') organizationId: string) {
		return this.manage(req, organizationId, (refresh) => companyProfiles(refresh, this.send));
	}

	@Put('profiles')
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@Header('Cache-Control', 'no-store')
	@ApiBody({ type: SelectionDto })
	@ApiOperation({ summary: 'Change company profiles or disconnect this application' })
	selectProfiles(
		@Req() req: RequestWithUser & Request,
		@Query('organizationId') organizationId: string,
		@Body() change: SelectionDto
	) {
		if (
			!change ||
			Object.keys(change).some((k) => !['policy', 'revision', 'profiles', 'enabled'].includes(k)) ||
			typeof change.enabled !== 'boolean' ||
			!Number.isSafeInteger(change.revision) ||
			typeof change.policy !== 'string' ||
			!Array.isArray(change.profiles) ||
			change.profiles.length > 128
		)
			throw new BadRequestException();
		return this.manage(req, organizationId, (refresh) => companyProfiles(refresh, this.send, change));
	}

	private readonly readTitle = (grant: ConsultationGrant, articleId: string) =>
		this.store.consultationTitle(grant.tenantId, grant.organizationId, articleId);

	@Get('title')
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'Preview the approved public Help Center title and its audience locally' })
	title(@Req() req: RequestWithUser & Request, @Query('organizationId') organizationId: string) {
		return this.manage(req, organizationId, (refresh) => approvedTitle(refresh, this.readTitle, this.send));
	}

	@Post('title')
	@HttpCode(200)
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@Header('Cache-Control', 'no-store')
	@ApiBody({ type: TitleDto })
	@ApiOperation({ summary: 'Share or withdraw the exact previewed title' })
	updateTitle(
		@Req() req: RequestWithUser & Request,
		@Query('organizationId') organizationId: string,
		@Body() change: TitleDto
	) {
		if (
			!change ||
			Object.keys(change).some((k) => !['action', 'approval'].includes(k)) ||
			!['publish', 'withdraw'].includes(change.action) ||
			typeof change.approval !== 'string' ||
			!/^\d{13}\.[a-f0-9]{64}$/.test(change.approval)
		)
			throw new BadRequestException();
		return this.manage(req, organizationId, (refresh) => approvedTitle(refresh, this.readTitle, this.send, change));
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
