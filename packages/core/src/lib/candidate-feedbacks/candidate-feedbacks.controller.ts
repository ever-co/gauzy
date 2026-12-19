import { Controller, HttpStatus, Get, Query, UseGuards, Post, Body, Put, Param, Delete, HttpCode, UsePipes } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { CommandBus } from '@nestjs/cqrs';
import { FindOptionsWhere } from 'typeorm';
import { PermissionsEnum, ICandidateFeedbackCreateInput, IPagination, ICandidateFeedback, ID } from '@gauzy/contracts';
import { CrudController, BaseQueryDTO } from './../core/crud';
import { CandidateFeedback } from './candidate-feedbacks.entity';
import { CandidateFeedbacksService } from './candidate-feedbacks.service';
import { PermissionGuard, TenantPermissionGuard } from './../shared/guards';
import { Permissions } from './../shared/decorators';
import { ParseJsonPipe, UUIDValidationPipe, UseValidationPipe, AbstractValidationPipe } from './../shared/pipes';
import { FeedbackDeleteCommand, FeedbackUpdateCommand } from './commands';
import { TenantOrganizationBaseDTO } from '../core/dto';

@ApiTags('CandidateFeedback')
@UseGuards(TenantPermissionGuard)
@Controller('/candidate-feedbacks')
export class CandidateFeedbacksController extends CrudController<CandidateFeedback> {
	constructor(
		private readonly candidateFeedbacksService: CandidateFeedbacksService,
		private readonly commandBus: CommandBus
	) {
		super(candidateFeedbacksService);
	}

	/**
	 * GET feedback by interview id
	 *
	 * The panel's verdicts on a candidate (the interviewer's notes, ratings and hire or reject status) are read with
	 * ORG_CANDIDATES_VIEW, as the candidates themselves are, on every read of this controller. Filing and editing
	 * one keep ORG_CANDIDATES_FEEDBACK_EDIT.
	 *
	 * @param interviewId
	 * @returns
	 */
	@ApiOperation({
		summary: 'Find feedbacks By Interview Id.'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found candidate feedbacks',
		type: CandidateFeedback
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'The caller does not hold ORG_CANDIDATES_VIEW' })
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_VIEW)
	@Get('interview/:interviewId')
	async findByInterviewId(
		@Param('interviewId', UUIDValidationPipe) interviewId: string
	): Promise<CandidateFeedback[]> {
		return this.candidateFeedbacksService.getFeedbacksByInterviewId(interviewId);
	}

	/**
	 * DELETE feedback by interview id
	 *
	 * @param interviewId
	 * @param feedbackId
	 * @returns
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT)
	@Delete('interview/:interviewId/:feedbackId')
	async deleteFeedback(
		@Param('interviewId', UUIDValidationPipe) interviewId: string,
		@Param('feedbackId', UUIDValidationPipe) feedbackId: string
	): Promise<any> {
		return await this.commandBus.execute(new FeedbackDeleteCommand(feedbackId, interviewId));
	}

	/**
	 * GET candidate feedback count
	 *
	 * @param filter
	 * @returns
	 */
	@ApiOperation({ summary: 'Find all candidate feedbacks counts in the same tenant' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found candidates feedback count'
	})
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'The caller does not hold ORG_CANDIDATES_VIEW' })
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_VIEW)
	@Get('count')
	async getCount(@Query() options: FindOptionsWhere<CandidateFeedback>): Promise<number> {
		return await this.candidateFeedbacksService.countBy(options);
	}

	/**
	 * GET candidate feedbacks by pagination
	 *
	 * @param filter
	 * @returns
	 */
	@ApiOperation({ summary: 'Find all candidate feedbacks in the same tenant using pagination.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found candidates in the tenant',
		type: CandidateFeedback
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'The caller does not hold ORG_CANDIDATES_VIEW' })
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_VIEW)
	@Get('pagination')
	@UseValidationPipe({ transform: true })
	async pagination(@Query() filter: BaseQueryDTO<CandidateFeedback>): Promise<IPagination<ICandidateFeedback>> {
		return this.candidateFeedbacksService.paginate(filter);
	}

	/**
	 * GET all candidate feedbacks
	 *
	 * @param data
	 * @returns
	 */
	@ApiOperation({
		summary: 'Find all candidate feedback.'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found candidate feedback',
		type: CandidateFeedback
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'The caller does not hold ORG_CANDIDATES_VIEW' })
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_VIEW)
	@Get()
	async findAll(@Query('data', ParseJsonPipe) data: any): Promise<IPagination<ICandidateFeedback>> {
		const { relations = [], findInput = null } = data;
		return this.candidateFeedbacksService.findAll({
			where: findInput,
			relations
		});
	}

	/**
	 * GET candidate feedback by id
	 *
	 * @param id
	 * @returns
	 */
	@ApiOperation({
		summary: 'Find candidate feedback by id'
	})
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found candidate feedback',
		type: CandidateFeedback
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'The caller does not hold ORG_CANDIDATES_VIEW' })
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_VIEW)
	@Get(':id')
	async findById(@Param('id', UUIDValidationPipe) id: string): Promise<ICandidateFeedback> {
		return this.candidateFeedbacksService.findOneByIdString(id);
	}

	/**
	 * CREATE candidate feedback
	 *
	 * @param body
	 * @returns
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT)
	@Post()
	async create(@Body() body: ICandidateFeedbackCreateInput): Promise<ICandidateFeedback> {
		return this.candidateFeedbacksService.create(body);
	}

	/**
	 * UPDATE candidate feedback by id
	 *
	 * @param id
	 * @param body
	 * @returns
	 */
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT)
	@Put(':id')
	async update(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: ICandidateFeedbackCreateInput
	): Promise<ICandidateFeedback> {
		return this.commandBus.execute(new FeedbackUpdateCommand(id, body));
	}

	/**
	 * Deletes a feedback outright.
	 *
	 * Overrides the inherited `CrudController.delete()` route only to attach a permission. The base declares the
	 * route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so any member of
	 * the tenant could delete one, while retiring it already needed `ORG_CANDIDATES_FEEDBACK_EDIT`
	 * (GHSA-v79w-54p2-wmh5). It now states the same, and the GraphQL field that mirrors it states the same.
	 *
	 * @param id The record to delete.
	 * @param options The inherited options, forwarded to the base route.
	 * @returns The store's delete result, as the base route answers it.
	 */
	@ApiOperation({ summary: 'Delete record' })
	@ApiResponse({ status: HttpStatus.NO_CONTENT, description: 'Record deleted successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT)
	@Delete(':id')
	async delete(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<any> {
		return await super.delete(id, ...options);
	}

	/**
	 * Soft deletes a record by id.
	 *
	 * Overrides the inherited `CrudController.softRemove()` route only to attach a permission. The base declares
	 * the route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so any member
	 * of the tenant could retire the row. It now states `ORG_CANDIDATES_FEEDBACK_EDIT`: the grant its create,
	 * update and delete-by-interview routes state (GHSA-v79w-54p2-wmh5). The GraphQL field that mirrors it states
	 * the same.
	 *
	 * @param id The record to soft delete.
	 * @param options The inherited options, forwarded to the service.
	 * @returns The soft-deleted record.
	 */
	@ApiOperation({ summary: 'Soft delete a record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record soft deleted successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT)
	@Delete(':id/soft')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<CandidateFeedback> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a record by id.
	 *
	 * Overrides the inherited `CrudController.softRecover()` route only to attach a permission. The base declares
	 * the route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so any member
	 * of the tenant could restore the row. It now states `ORG_CANDIDATES_FEEDBACK_EDIT`: the grant its create,
	 * update and delete-by-interview routes state (GHSA-v79w-54p2-wmh5). The GraphQL field that mirrors it states
	 * the same.
	 *
	 * @param id The record to restore.
	 * @param options The inherited options, forwarded to the service.
	 * @returns The restored record.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record restored successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found or not in a soft-deleted state' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(PermissionGuard)
	@Permissions(PermissionsEnum.ORG_CANDIDATES_FEEDBACK_EDIT)
	@Put(':id/recover')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<CandidateFeedback> {
		return await super.softRecover(id, ...options);
	}
}
