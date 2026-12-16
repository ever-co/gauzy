import {
	Body,
	Controller,
	Get,
	Header,
	Headers,
	HttpCode,
	NotFoundException,
	Param,
	Post,
	UseGuards
} from '@nestjs/common';
import { Public } from '@gauzy/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionGuard, Permissions, RequestContext, TenantPermissionGuard } from '@gauzy/core';
import { AnalysisBroker } from './analysis-broker';
import { isId, only, requireValid } from './analysis-wire';

function principal(auth?: string) {
	const tenant = RequestContext.currentTenantId();
	const org = RequestContext.currentOrganizationId();
	const actor = RequestContext.currentUserId();
	requireValid(
		isId(tenant) &&
			isId(org) &&
			isId(actor) &&
			!RequestContext.currentUser()?.embedCredentialId &&
			RequestContext.currentOAuthAppScopes() === null &&
			typeof auth === 'string' &&
			/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth)
	);
	return { tenant, org, actor };
}

@Controller('/integration/ai/analysis')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.ORG_JOB_SEARCH, PermissionsEnum.ORG_JOB_MATCHING_VIEW, PermissionsEnum.TIME_TRACKER)
export class AnalysisController {
	constructor(private readonly broker: AnalysisBroker) {}

	@Post('jobs')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	async submit(@Headers('authorization') auth: string, @Body() input: unknown) {
		try {
			return await this.broker.submit(principal(auth), input);
		} catch {
			throw new NotFoundException();
		}
	}

	@Post('inbox')
	@HttpCode(200)
	@Header('Cache-Control', 'private, no-store')
	async inbox(@Headers('authorization') auth: string, @Body() input: unknown) {
		try {
			only(input, ['employee']);
			requireValid(isId(input.employee));
			return await this.broker.inbox(principal(auth), input.employee);
		} catch {
			throw new NotFoundException();
		}
	}

	@Get('jobs/:job')
	@Header('Cache-Control', 'no-store')
	async review(@Headers('authorization') auth: string, @Param('job') job: string) {
		try {
			return await this.broker.review(principal(auth), job);
		} catch {
			throw new NotFoundException();
		}
	}
	@Post('jobs/:job/review-approvals')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	async approveReview(@Headers('authorization') auth: string, @Param('job') job: string, @Body() input: unknown) {
		try {
			return await this.broker.approveReview(principal(auth), job, input);
		} catch {
			throw new NotFoundException();
		}
	}

	@Post('jobs/:job/open-review')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	async openReview(@Headers('authorization') auth: string, @Param('job') job: string, @Body() input: unknown) {
		try {
			return await this.broker.openReview(principal(auth), job, input);
		} catch {
			throw new NotFoundException();
		}
	}
}

function proof(headers: Record<string, unknown>) {
	requireValid(
		process.env.GAUZY_ANALYSIS_ENABLED === 'true' &&
			['cookie', 'origin', 'authorization', 'tenant-id', 'x-app-id', 'x-api-key', 'x-service-token'].every(
				(name) => headers[name] === undefined
			)
	);
	return headers['x-analysis-proof'];
}

/** No user credentials on callbacks. The broker verifies each signed action and payload before access. */
@Controller('/integration/ai/analysis')
export class AnalysisCallbackController {
	constructor(private readonly broker: AnalysisBroker) {}

	@Public()
	@Post('read')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	async read(@Headers() headers: Record<string, unknown>, @Body() input: unknown) {
		try {
			return await this.broker.read(proof(headers), input);
		} catch {
			throw new NotFoundException();
		}
	}

	@Public()
	@Post('return')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	async receive(@Headers() headers: Record<string, unknown>, @Body() input: unknown) {
		try {
			return await this.broker.write(proof(headers), input);
		} catch {
			throw new NotFoundException();
		}
	}
}
