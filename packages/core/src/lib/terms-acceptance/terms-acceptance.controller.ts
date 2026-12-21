import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { AcceptanceRecord } from 'terms-acceptance';
import { Public } from '@gauzy/common';
import { ITermsAcceptanceDocument, ITermsNoticeDates, ITermsPendingDocument, PermissionsEnum } from '@gauzy/contracts';
import { Permissions } from '../shared/decorators';
import { PermissionGuard, TenantPermissionGuard } from '../shared/guards';
import { UseValidationPipe } from '../shared/pipes';
import { AcceptTermsDTO, TermsNoticeSeenDTO } from './dto';
import { TermsAcceptanceService } from './terms-acceptance.service';

@ApiTags('Terms')
@Controller('/terms')
export class TermsAcceptanceController {
	constructor(private readonly termsAcceptanceService: TermsAcceptanceService) {}

	/**
	 * The documents a new account must accept, as currently published.
	 *
	 * Public and unauthenticated by necessity — it is read by the signup and
	 * invite-acceptance forms, before any account exists.
	 *
	 * The point of serving this rather than hard-coding versions in the client is
	 * that the value which gates the submit button and the value which is posted
	 * back on submit are then the same object. Dropping it becomes a visible act
	 * rather than an omission, which is exactly how the checkbox came to be
	 * decorative in the first place.
	 */
	@ApiOperation({ summary: 'List the legal documents a new account must accept' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Document id, version, sha256 and locale for each required document.'
	})
	@Get('/required')
	@Public()
	async getRequiredDocuments(@Query('locale') locale?: string): Promise<ITermsAcceptanceDocument[]> {
		return this.termsAcceptanceService.getRequiredDocuments(locale);
	}

	/**
	 * The required documents the caller has not accepted in their current version.
	 *
	 * Read by the web app after sign-in to show the notice about updated Terms. The person is the
	 * credential's and no parameter names another one. An installation that has not turned the notice on
	 * (`TERMS_UPDATE_NOTICE_ENABLED=true`) answers an empty list.
	 *
	 * Asks for a signed-in user and no permission: everyone with an account has to be told, also under a
	 * role that may not edit its own profile.
	 *
	 * Each document carries when the caller first saw its notice and from which day it applies to them. This
	 * read records nothing; `POST /terms/seen` does, once the notice is on the screen.
	 */
	@ApiOperation({ summary: 'List the legal documents the caller has not accepted in their current version' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'The documents still to accept; empty when there are none or the notice is switched off.'
	})
	@UseGuards(TenantPermissionGuard)
	@Get('/pending')
	async getPendingDocuments(@Query('locale') locale?: string): Promise<ITermsPendingDocument[]> {
		return this.termsAcceptanceService.pendingOfCaller(locale);
	}

	/**
	 * Record that the notice about a document was shown to the caller.
	 *
	 * The first time counts, and a repeated call answers it. The body names a document and a version; the
	 * person, the tenant and the moment are the server's. Writes nothing while the notice is switched off.
	 */
	@ApiOperation({ summary: 'Record that the notice about a legal document was shown to the caller' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'When the caller first saw the notice, and from which day the version applies to them.'
	})
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'There is no notice about this document and version.' })
	@HttpCode(HttpStatus.OK)
	@UseGuards(TenantPermissionGuard)
	@Post('/seen')
	@UseValidationPipe({ whitelist: true, transform: true })
	async markSeen(@Body() input: TermsNoticeSeenDTO): Promise<ITermsNoticeDates> {
		return this.termsAcceptanceService.markSeenByCaller(input);
	}

	/**
	 * Record the caller's acceptance of the documents it was shown.
	 *
	 * The re-accept path for an account that already exists: signup and invite acceptance record their own,
	 * and this is how a signed-in person accepts a document that has been republished since. The person is
	 * the credential's — the body names documents, never a user — so an acceptance can only ever be one's
	 * own. Every claim is checked against the published corpus before it is written, and a repeated
	 * submission answers the records already on file.
	 *
	 * Asks for a signed-in user and no permission. The Terms bind everyone with an account, so everyone must be
	 * able to accept them, also under a role that may not edit its own profile. What a permission would have
	 * kept out besides, a third-party application acting for the person, the service refuses.
	 */
	@ApiOperation({ summary: "Record the caller's acceptance of published legal documents" })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'One acceptance record per document.' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'A claim does not match published text.' })
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'The request comes from a third-party application.' })
	@HttpCode(HttpStatus.CREATED)
	@UseGuards(TenantPermissionGuard)
	@Post('/accept')
	@UseValidationPipe({ whitelist: true, transform: true })
	async accept(@Body() input: AcceptTermsDTO): Promise<AcceptanceRecord[]> {
		return this.termsAcceptanceService.acceptAsCaller(input.terms);
	}

	/**
	 * Every acceptance on file for the caller in the caller's tenant, newest first, integrity-checked.
	 *
	 * Stated under `PROFILE_EDIT`, the grant a person manages their own account under: the read answers the
	 * caller's own evidence and nothing else.
	 */
	@ApiOperation({ summary: "List the caller's own terms acceptances" })
	@ApiResponse({ status: HttpStatus.OK, description: 'The acceptance records, newest first.' })
	@UseGuards(TenantPermissionGuard, PermissionGuard)
	@Permissions(PermissionsEnum.PROFILE_EDIT)
	@Get('/acceptances')
	async acceptances(): Promise<AcceptanceRecord[]> {
		return this.termsAcceptanceService.historyOfCaller();
	}
}
