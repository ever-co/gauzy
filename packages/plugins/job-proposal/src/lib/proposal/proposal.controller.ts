import { Controller, HttpStatus, Post, Body, Get, Query, UseGuards, Put, Param } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { CommandBus } from '@nestjs/cqrs';
import {
	ID,
	IProposal,
	IPagination,
	PermissionsEnum,
	IPaginationParam,
	IProposalCreateInput,
	IProposalFindInput,
	IProposalNeighbours
} from '@gauzy/contracts';
import {
	Permissions,
	PermissionGuard,
	TenantPermissionGuard,
	UseValidationPipe,
	BaseQueryDTO,
	UUIDValidationPipe,
	FindOptionsQueryDTO,
	CrudFactory,
	CountQueryDTO
} from '@gauzy/core';
import { ProposalCreateCommand, ProposalUpdateCommand } from './commands';
import { ProposalService } from './proposal.service';
import { Proposal } from './proposal.entity';
import { CreateProposalDTO, ProposalNeighboursQueryDTO, UpdateProposalDTO } from './dto';

@ApiTags('Proposal')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.ORG_PROPOSALS_EDIT)
@Controller('/proposal')
export class ProposalController extends CrudFactory<
	Proposal,
	IPaginationParam,
	IProposalCreateInput,
	IProposalCreateInput,
	IProposalFindInput
>(BaseQueryDTO, CreateProposalDTO, UpdateProposalDTO, CountQueryDTO) {
	constructor(
		private readonly _proposalService: ProposalService,
		private readonly _commandBus: CommandBus
	) {
		super(_proposalService);
	}

	/**
	 * Get the count of proposals in the same tenant based on the provided query options.
	 *
	 * @param options Query options to filter proposal counts.
	 * @returns The count of proposals meeting the criteria.
	 */
	@ApiOperation({ summary: 'Get proposal count in the same tenant' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Successfully retrieved the proposal count.'
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid query parameters. Please check your input.'
	})
	@ApiResponse({
		status: HttpStatus.INTERNAL_SERVER_ERROR,
		description: 'An error occurred while retrieving the proposal count.'
	})
	@Permissions(PermissionsEnum.ORG_PROPOSALS_VIEW)
	@Get('count')
	@UseValidationPipe()
	async getCount(@Query() options: CountQueryDTO<Proposal>): Promise<number> {
		return await this._proposalService.countBy(options);
	}

	/**
	 * Get proposals by pagination.
	 *
	 * @param params Pagination parameters including page number and limit.
	 * @returns Paginated list of proposals.
	 */
	@ApiOperation({ summary: 'Get proposals by pagination' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Proposals retrieved successfully',
		type: Proposal
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid pagination parameters provided'
	})
	@Permissions(PermissionsEnum.ORG_PROPOSALS_VIEW)
	@Get('pagination')
	@UseValidationPipe({ transform: true })
	async pagination(@Query() params: BaseQueryDTO<Proposal>): Promise<IPagination<IProposal>> {
		return await this._proposalService.pagination(params);
	}

	/**
	 * Find all proposals based on the provided options.
	 *
	 * @param data The options for finding proposals.
	 * @returns The found proposals.
	 */
	@ApiOperation({ summary: 'Find all proposals' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Proposals found',
		type: Proposal
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'No proposals found'
	})
	@Permissions(PermissionsEnum.ORG_PROPOSALS_VIEW)
	@Get()
	@UseValidationPipe()
	async findAll(@Query() options: BaseQueryDTO<Proposal>): Promise<IPagination<IProposal>> {
		return await this._proposalService.findAll(options);
	}

	/**
	 * Find the proposals just before and just after one proposal in the proposals list (newest
	 * `valueDate` first, then newest `createdAt`, then `id`), for the details page's Previous and
	 * Next buttons. Returns their ids and dates only.
	 *
	 * @param id The ID of the open proposal.
	 * @param query The employee selected in the header, if any.
	 * @returns The previous and next proposal, each `null` at the ends of the list.
	 */
	@ApiOperation({ summary: 'Find the previous and next proposal in the proposals list' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'The previous and next proposal (id and dates), each null at the ends of the list'
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Proposal not found'
	})
	@Permissions(PermissionsEnum.ORG_PROPOSALS_VIEW)
	@Get(':id/neighbours')
	@UseValidationPipe({ transform: true, whitelist: true })
	async findNeighbours(
		@Param('id', UUIDValidationPipe) id: ID,
		@Query() query: ProposalNeighboursQueryDTO
	): Promise<IProposalNeighbours> {
		return await this._proposalService.findNeighbours(id, query);
	}

	/**
	 * Find a single proposal by its ID.
	 *
	 * @param id The ID of the proposal to find.
	 * @param options Additional options for the query.
	 * @returns The found proposal.
	 */
	@ApiOperation({ summary: 'Find a single proposal by ID' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Proposal found',
		type: Proposal
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Proposal not found'
	})
	@Permissions(PermissionsEnum.ORG_PROPOSALS_VIEW)
	@Get(':id')
	async findById(
		@Param('id', UUIDValidationPipe) id: string,
		@Query() options: FindOptionsQueryDTO<Proposal>
	): Promise<IProposal> {
		return await this._proposalService.findOneByIdString(id, { relations: options.relations || [] });
	}

	/**
	 * Create a new proposal record.
	 *
	 * @param entity The data to create the proposal.
	 * @returns The newly created proposal.
	 */
	@ApiOperation({ summary: 'Create a new proposal record' })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'Proposal created successfully',
		type: Proposal
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Invalid input. The response body may contain clues as to what went wrong'
	})
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() entity: CreateProposalDTO): Promise<IProposal> {
		return await this._commandBus.execute(new ProposalCreateCommand(entity));
	}

	/**
	 * Update a single proposal by its ID.
	 *
	 * @param id The ID of the proposal to update.
	 * @param entity The updated proposal data.
	 * @returns The updated proposal.
	 */
	@ApiOperation({ summary: 'Update a single proposal by ID' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Proposal updated successfully',
		type: Proposal
	})
	@ApiResponse({
		status: HttpStatus.NOT_FOUND,
		description: 'Proposal not found'
	})
	@Put(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(@Param('id', UUIDValidationPipe) id: string, @Body() entity: UpdateProposalDTO): Promise<IProposal> {
		return await this._commandBus.execute(new ProposalUpdateCommand(id, entity));
	}
}
