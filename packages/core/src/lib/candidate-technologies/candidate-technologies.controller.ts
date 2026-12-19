import { Controller, UseGuards, Post, Body, Delete, Param, Get, Put, Query, HttpStatus, HttpCode, UsePipes } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CommandBus } from '@nestjs/cqrs';
import { RolesEnum, ICandidateTechnologies, IPagination, ID } from '@gauzy/contracts';
import { BaseQueryDTO, CrudController } from './../core/crud';
import { RoleGuard, TenantPermissionGuard } from './../shared/guards';
import { Roles } from './../shared/decorators';
import { ParseJsonPipe, UUIDValidationPipe, AbstractValidationPipe } from './../shared/pipes';
import { CandidateTechnologiesService } from './candidate-technologies.service';
import { CandidateTechnologies } from './candidate-technologies.entity';
import {
	CandidateTechnologiesBulkCreateCommand,
	CandidateTechnologiesBulkDeleteCommand,
	CandidateTechnologiesBulkUpdateCommand
} from './commands';
import { TenantOrganizationBaseDTO } from '../core/dto';
import { FindOptionsWhere } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';

@ApiTags('CandidateTechnology')
@UseGuards(TenantPermissionGuard)
@Controller('/candidate-technologies')
export class CandidateTechnologiesController extends CrudController<CandidateTechnologies> {
	constructor(
		private readonly candidateTechnologiesService: CandidateTechnologiesService,
		private readonly commandBus: CommandBus
	) {
		super(candidateTechnologiesService);
	}

	/**
	 * CREATE bulk candidate technologies
	 *
	 * @param body
	 * @returns
	 */
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Post('bulk')
	async createBulkCandidateTechnologies(@Body() body: any): Promise<ICandidateTechnologies[]> {
		const { interviewId = null, technologies = [] } = body;
		return await this.commandBus.execute(new CandidateTechnologiesBulkCreateCommand(interviewId, technologies));
	}

	/**
	 * UPDATE bulk candidate technologies
	 *
	 * @param body
	 * @returns
	 */
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Put('bulk')
	async updateBulkCandidateTechnologies(@Body() body: ICandidateTechnologies[]): Promise<ICandidateTechnologies[]> {
		return await this.commandBus.execute(new CandidateTechnologiesBulkUpdateCommand(body));
	}

	/**
	 * GET candidate technology by feedback id
	 *
	 * @param interviewId
	 * @returns
	 */
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Get('interview/:interviewId')
	async findByInterviewId(
		@Param('interviewId', UUIDValidationPipe) interviewId: string
	): Promise<ICandidateTechnologies[]> {
		return await this.candidateTechnologiesService.getTechnologiesByInterviewId(interviewId);
	}

	/**
	 * DELETE bulk candidate technology by id
	 *
	 * @param id
	 * @param data
	 * @returns
	 */
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Delete('bulk/:id')
	async deleteBulkTechnologies(
		@Param('id', UUIDValidationPipe) id: string,
		@Query('data', ParseJsonPipe) data: any
	): Promise<any> {
		const { technologies = null } = data;
		return await this.commandBus.execute(new CandidateTechnologiesBulkDeleteCommand(id, technologies));
	}

	/**
	 * Counts the technologies.
	 *
	 * Overrides the inherited `CrudController.getCount()` route only to state the roles every other route of this
	 * controller states: the base declares it with none. A
	 * candidate counts the rows of their own interviews (`CandidateInterviewCriteriaService`).
	 *
	 * @param options The conditions to count by.
	 * @returns The number of rows.
	 */
	@ApiOperation({ summary: 'Get total record count' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Total record count retrieved successfully' })
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Get('count')
	async getCount(@Query() options?: FindOptionsWhere<CandidateTechnologies>): Promise<number | void> {
		return await super.getCount(options);
	}

	/**
	 * Pages through the technologies.
	 *
	 * Overrides the inherited `CrudController.pagination()` route only to state the roles every other route of this
	 * controller states: the base declares it with none. A candidate
	 * reads the rows of their own interviews (`CandidateInterviewCriteriaService`).
	 *
	 * @param filter The page and its conditions.
	 * @returns One page of rows.
	 */
	@ApiOperation({ summary: 'Get paginated records' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Records retrieved successfully' })
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Get('pagination')
	async pagination(
		@Query() filter?: BaseQueryDTO<CandidateTechnologies>,
		...options: any[]
	): Promise<IPagination<CandidateTechnologies> | undefined> {
		return await super.pagination(filter, ...options);
	}

	/**
	 * GET all candidate technologies
	 *
	 * @param data
	 * @returns
	 */
	@ApiOperation({ summary: 'Find all candidate technologies.' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Found candidate technologies',
		type: CandidateTechnologies
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Record not found'
	})
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Get()
	findAll(@Query('data', ParseJsonPipe) data: any): Promise<IPagination<ICandidateTechnologies>> {
		const { findInput, relations } = data;
		return this.candidateTechnologiesService.findAll({
			where: findInput,
			relations
		});
	}

	/**
	 * Reads one candidate technology.
	 *
	 * Overrides the inherited `CrudController.findById()` route only to state the roles every other route of this
	 * controller states: the base declares it with none. A
	 * candidate reads a row of their own interviews only; any other is answered as not found.
	 *
	 * @param id The row's id.
	 * @returns The row.
	 */
	@ApiOperation({ summary: 'Find record by ID' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Record retrieved successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Get(':id')
	async findById(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<CandidateTechnologies> {
		return await super.findById(id, ...options);
	}

	/**
	 * CREATE candidate technologies
	 *
	 * @param body
	 * @returns
	 */
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Post()
	async create(@Body() body: CandidateTechnologies): Promise<ICandidateTechnologies> {
		return this.candidateTechnologiesService.create(body);
	}

	/**
	 * DELETE candidate technologies by id
	 *
	 * @param id
	 * @returns
	 */
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Delete(':id')
	delete(@Param('id', UUIDValidationPipe) id: string): Promise<any> {
		return this.candidateTechnologiesService.delete(id);
	}

	/**
	 * Updates technologies.
	 *
	 * Overrides the inherited `CrudController.update()` route only to attach its role guard. Every other write of
	 * this controller runs under `RoleGuard` for `CANDIDATE`, `SUPER_ADMIN` and `ADMIN`, but the inherited update
	 * declared no guard of its own, and `PermissionGuard` answers `true` to empty metadata, so any member of the
	 * tenant could rewrite a candidate's technologies (GHSA-v79w-54p2-wmh5). The base route still strips the
	 * members a body never writes.
	 *
	 * @param id The record to update.
	 * @param entity The columns to change.
	 * @param options The inherited options, forwarded to the base route.
	 * @returns The store's update result, as the base route answers it.
	 */
	@ApiOperation({ summary: 'Update existing record' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Record updated successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid input provided for update' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Put(':id')
	async update(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: QueryDeepPartialEntity<CandidateTechnologies>,
		...options: any[]
	): Promise<any> {
		return await super.update(id, entity, ...options);
	}

	/**
	 * Soft deletes a record by id.
	 *
	 * Overrides the inherited `CrudController.softRemove()` route only to attach its role guard. The base declares
	 * the route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so any member
	 * of the tenant could retire the row. It now states the roles `CANDIDATE`, `SUPER_ADMIN`, `ADMIN`: the role
	 * set every other route of this controller states (GHSA-v79w-54p2-wmh5).
	 *
	 * @param id The record to soft delete.
	 * @param options The inherited options, forwarded to the service.
	 * @returns The soft-deleted record.
	 */
	@ApiOperation({ summary: 'Soft delete a record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record soft deleted successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Delete(':id/soft')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<CandidateTechnologies> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a record by id.
	 *
	 * Overrides the inherited `CrudController.softRecover()` route only to attach its role guard. The base
	 * declares the route with no permission metadata, and `PermissionGuard` answers `true` to empty metadata, so
	 * any member of the tenant could restore the row. It now states the roles `CANDIDATE`, `SUPER_ADMIN`, `ADMIN`:
	 * the role set every other route of this controller states (GHSA-v79w-54p2-wmh5).
	 *
	 * @param id The record to restore.
	 * @param options The inherited options, forwarded to the service.
	 * @returns The restored record.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record restored successfully' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found or not in a soft-deleted state' })
	@HttpCode(HttpStatus.ACCEPTED)
	@UseGuards(RoleGuard)
	@Roles(RolesEnum.CANDIDATE, RolesEnum.SUPER_ADMIN, RolesEnum.ADMIN)
	@Put(':id/recover')
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<CandidateTechnologies> {
		return await super.softRecover(id, ...options);
	}
}
