import { Controller, Get, Header, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RolesEnum } from '@gauzy/contracts';
import { RoleGuard, Roles, TenantPermissionGuard } from '@gauzy/core';
import type { LicenceSummary } from './licence-summary';
import { EverConnectLicenceSummaryService, LicenceSummaryUser } from './licence-summary.service';

/** The request as the route reads it: the signed-in user and the headers that name the host it was sent to. */
export interface LicenceSummaryRequest {
	user?: LicenceSummaryUser;
	headers?: Record<string, string | string[] | undefined>;
}

/** The headers that say which host the request was sent to and from (read only to recognise Ever's own hosts). */
const HOST_HEADERS = ['host', 'x-forwarded-host', 'origin'] as const;

function hostsOf(request: LicenceSummaryRequest | undefined): string[] {
	const hosts: string[] = [];
	for (const name of HOST_HEADERS) {
		const value = request?.headers?.[name];
		for (const part of Array.isArray(value) ? value : [value]) {
			if (typeof part === 'string' && part.trim() !== '') {
				hosts.push(part);
			}
		}
	}
	return hosts;
}

/**
 * `GET /api/ever-connect/licence-summary`: the members of the caller's tenant, what the installation's
 * licence covers and what to suggest. For owners and administrators (`SUPER_ADMIN`, `ADMIN`; 403 for
 * every other role).
 *
 * Read-only, and it only informs the web apps: no request is sent anywhere to answer it, and nothing in
 * the API reads it to refuse or limit anything. It is served whether or not the Ever Platform connection
 * is loaded (`EVER_CONNECT_ENABLED`): without the connection it answers `not_connected`.
 */
@ApiTags('Ever Platform')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, RoleGuard)
@Roles(RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
@Controller('/ever-connect')
export class EverConnectLicenceController {
	constructor(private readonly licence: EverConnectLicenceSummaryService) {}

	@Get('licence-summary')
	@Header('Cache-Control', 'no-store')
	async summary(@Req() request: LicenceSummaryRequest): Promise<LicenceSummary> {
		return this.licence.summary(request?.user, hostsOf(request));
	}
}
