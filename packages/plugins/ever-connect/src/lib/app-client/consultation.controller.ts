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
	Logger,
	NotFoundException,
	OnModuleDestroy,
	OnModuleInit,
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
	Length,
	Matches,
	Min
} from 'class-validator';
import type { Request } from 'express';
import { type ICompanyConsultation, type ICompanyProfileSelection, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { PermissionGuard, Permissions, RequestContext, RoleGuard, Roles, TenantPermissionGuard } from '@gauzy/core';
import type { IAiChatConsultationTurn } from '@gauzy/plugin-ai-chat';
import { EVER_CONNECT_ENV, EVER_CONNECT_FETCH, EVER_CONNECT_SETTINGS } from '../ever-connect.constants';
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
	type ConsultationSettings,
	type TitleSource,
	type ReadTitle
} from './consultation';
import { TitleWatch } from './title-watch';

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

function canReview(source: 'documents' | 'evidence') {
	return RequestContext.hasPermissions(
		source === 'documents'
			? [PermissionsEnum.DOCS_READ, PermissionsEnum.DOCS_MANAGE]
			: [PermissionsEnum.ORG_HELP_CENTER_EDIT]
	);
}

function validateTitleChange(change: TitleDto) {
	if (
		!change ||
		Object.keys(change).some((k) => !['action', 'approval'].includes(k)) ||
		!['publish', 'withdraw'].includes(change.action) ||
		typeof change.approval !== 'string' ||
		!/^\d{13}\.[a-f0-9]{64}$/.test(change.approval)
	)
		throw new BadRequestException();
}

@ApiTags('Ever Platform')
@ApiBearerAuth()
@UseGuards(EverConnectEnabledGuard, TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.AI_CHAT_ACCESS)
@Controller('/ever-connect/company-consultation')
export class ConsultationController implements OnModuleInit, OnModuleDestroy {
	private readonly active = new Set<string>();
	private readonly used = new Map<string, number>();
	private unregister?: () => void;
	private watch?: TitleWatch;
	private lastWatchWarning = 0;
	constructor(
		private readonly store: EverConnectStore,
		private readonly operator: EverConnectOperatorService,
		@Inject(CONSULTATION_SETTINGS) private readonly settings: ConsultationSettings,
		@Optional() @Inject(EVER_CONNECT_FETCH) private readonly send?: typeof fetch,
		@Optional() @Inject(EVER_CONNECT_ENV) private readonly env: Record<string, string | undefined> = process.env,
		@Optional() @Inject(EVER_CONNECT_SETTINGS) private readonly platform?: { version: string }
	) {}

	onModuleInit(): void {
		if (this.settings?.watchTitles && (this.settings.evidence || this.settings.documents)) {
			this.watch = new TitleWatch({
				store: this.store.sql,
				grant: ({ tenantId, organizationId, memberId }) => this.linkedGrant(tenantId, organizationId, memberId),
				member: ({ tenantId, organizationId, memberId }) =>
					this.store.consultationMembershipActive(tenantId, organizationId, memberId),
				title: (source) => this.readTitle(source),
				send: this.send,
				onFailure: () => {
					if (Date.now() - this.lastWatchWarning < 60000) return;
					this.lastWatchWarning = Date.now();
					Logger.warn(
						'A Company SI title could not be rechecked or withdrawn. Check grants, storage and connectivity.',
						ConsultationController.name
					);
				}
			});
			this.watch.start();
		}
		// Deployments without the optional chat engine must still load the connection plugin.
		let chat: typeof import('@gauzy/plugin-ai-chat');
		try {
			// eslint-disable-next-line @typescript-eslint/no-var-requires
			chat = require('@gauzy/plugin-ai-chat');
		} catch {
			return;
		}
		this.unregister = chat.AiChatToolRegistry?.registerConsultation?.((turn) => this.ask(turn));
	}

	onModuleDestroy(): void {
		this.watch?.stop();
		this.unregister?.();
		this.unregister = undefined;
		this.used.clear();
	}

	private async scope(req: RequestWithUser & Request, organizationId?: string) {
		const scope = await organizationScope(req, organizationId, this.store, this.operator);
		const selected = req.headers['organization-id'];
		const tenant = req.headers['tenant-id'];
		if ((selected && selected !== scope.organizationId) || (tenant && tenant !== scope.tenantId)) {
			throw new ForbiddenException();
		}
		return scope;
	}

	private async grant(scope: Pick<OrganizationScope, 'userId' | 'tenantId' | 'organizationId'>) {
		const { tenantId, organizationId, userId } = scope;
		const memberId = await this.store.consultationMember(tenantId, organizationId, userId);
		if (!memberId) throw new NotFoundException();
		return this.linkedGrant(tenantId, organizationId, memberId);
	}

	private async linkedGrant(tenantId: string, organizationId: string, memberId: string) {
		const [connection, link] = await Promise.all([
			this.store.connection(),
			this.store.linkOf(tenantId, organizationId)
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
		if (!this.unregister) return { available: false };
		try {
			const grant = await this.grant(scope);
			return {
				available: true,
				...(isAdmin(req) && grant.administration ? { profiles: true } : {}),
				...(isAdmin(req) && grant.evidence && canReview('evidence') ? { evidence: true } : {}),
				...(isAdmin(req) && grant.documents && canReview('documents') ? { documents: true } : {})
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

	private readTitle(source: TitleSource): ReadTitle {
		return (grant, id) =>
			source === 'documents'
				? this.store.consultationDocumentTitle(
						grant.tenantId,
						grant.organizationId,
						id,
						grant.documents!.contentRevision
					)
				: this.store.consultationTitle(grant.tenantId, grant.organizationId, id);
	}

	private reviewTitle(
		req: RequestWithUser & Request,
		organizationId: string,
		source: 'documents' | 'evidence',
		change?: TitleDto
	) {
		if (this.settings.watchTitles && !this.watch && change?.action === 'publish')
			throw new ServiceUnavailableException('company_consultation_unavailable');
		if (!canReview(source)) return Promise.reject(new ForbiddenException());
		return this.manage(req, organizationId, (refresh) =>
			approvedTitle(
				async () => {
					if (!isAdmin(req) || !canReview(source)) throw new DeniedApproval();
					return refresh();
				},
				this.readTitle(source),
				this.send,
				change,
				source,
				this.watch?.register
			)
		);
	}

	@Get('title')
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'Preview the approved public Help Center title and its audience locally' })
	title(@Req() req: RequestWithUser & Request, @Query('organizationId') organizationId: string) {
		return this.reviewTitle(req, organizationId, 'evidence');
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
		validateTitleChange(change);
		return this.reviewTitle(req, organizationId, 'evidence', change);
	}

	@Get('document-title')
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'Preview the approved organization Docs title and audience locally' })
	documentTitle(@Req() req: RequestWithUser & Request, @Query('organizationId') organizationId: string) {
		return this.reviewTitle(req, organizationId, 'documents');
	}

	@Post('document-title')
	@HttpCode(200)
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@Header('Cache-Control', 'no-store')
	@ApiBody({ type: TitleDto })
	@ApiOperation({ summary: 'Share or withdraw the reviewed organization Docs title' })
	updateDocumentTitle(
		@Req() req: RequestWithUser & Request,
		@Query('organizationId') organizationId: string,
		@Body() change: TitleDto
	) {
		validateTitleChange(change);
		return this.reviewTitle(req, organizationId, 'documents', change);
	}

	private async ask(turn: IAiChatConsultationTurn): Promise<ICompanyConsultation> {
		const key = JSON.stringify([turn.tenantId, turn.organizationId, turn.userId]);
		const replay = JSON.stringify([key, turn.requestId]);
		const time = Date.now();
		for (const [id, expiry] of this.used) if (expiry <= time) this.used.delete(id);
		if (this.used.has(replay) || this.used.size >= 4096 || this.active.has(key) || this.active.size >= 32)
			throw new HttpException('consultation_busy', 429);
		this.active.add(key);
		const grant = async () => {
			if (
				!this.unregister ||
				this.env.EVER_CONNECT_ENABLED !== 'true' ||
				this.env.GAUZY_SI_CHAT_ENABLED !== 'true' ||
				this.env.GAUZY_AI_CHAT_ENABLED?.trim().toLowerCase() === 'false'
			)
				throw new NotFoundException();
			return this.grant(turn);
		};
		try {
			return await consult(
				async () => {
					await turn.checkAccess();
					const current = await grant();
					// Kept only for a caller who may consult: anyone else could fill the list the installation shares.
					this.used.set(replay, time + 300000);
					return current;
				},
				turn.question,
				turn.requestId,
				this.send,
				turn.signal,
				turn.conversationId,
				grant,
				this.settings.sdkTokens
					? (await import('./consultation-token')).sdkIssuer(this.platform?.version ?? '0.0.0')
					: undefined
			);
		} catch {
			// Do not return or log upstream errors, questions, credentials or evidence.
			throw new ServiceUnavailableException('company_consultation_unavailable');
		} finally {
			this.active.delete(key);
		}
	}
}
