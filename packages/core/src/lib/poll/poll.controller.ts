import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ID, IPollView } from '@gauzy/contracts';
import { Idempotent } from '../idempotency/idempotent.decorator';
import { PermissionGuard, TenantPermissionGuard } from '../shared/guards';
import { UUIDValidationPipe, UseValidationPipe } from '../shared/pipes';
import { CreatePollDTO, PollHostQueryDTO, VotePollDTO } from './dto/poll.dto';
import { PollService } from './poll.service';

/**
 * Polls on records. No route states a permission: who reads, adds, votes on, closes and deletes the polls of a record
 * is the host access policy of its type (`@PollHostAccessPolicy()`), applied by the service to every call. A record type
 * without one carries no polls, so with no host registered every write is refused and every read finds nothing.
 */
@ApiTags('Polls')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Controller('/polls')
export class PollController {
	constructor(private readonly pollService: PollService) {}

	@ApiOperation({ summary: 'List the polls of a record, oldest first, with their results' })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Not a record the caller can read' })
	@Get('/')
	@UseValidationPipe({ whitelist: true, transform: true })
	async findByHost(@Query() query: PollHostQueryDTO): Promise<IPollView[]> {
		return await this.pollService.findByHost(query);
	}

	@ApiOperation({ summary: 'Read a poll with its results, and who chose each option when it shows who voted' })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Not a poll the caller can read' })
	@Get('/:id')
	async findOne(@Param('id', UUIDValidationPipe) id: ID): Promise<IPollView> {
		return await this.pollService.findOne(id);
	}

	@ApiOperation({ summary: 'Add a poll to a record' })
	@ApiResponse({ status: HttpStatus.CREATED })
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'A record type that carries no polls, or options and answer rules that do not hold'
	})
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'The caller may read the record but not add a poll' })
	@Post('/')
	@HttpCode(HttpStatus.CREATED)
	@Idempotent({ scope: 'poll.create', required: false, resourceType: 'poll' })
	@UseValidationPipe({ whitelist: true, transform: true })
	async create(@Body() input: CreatePollDTO): Promise<IPollView> {
		return await this.pollService.create(input);
	}

	@ApiOperation({ summary: "Cast, change or withdraw (no option) the caller's vote" })
	@ApiResponse({ status: HttpStatus.OK })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The poll is closed, or does not let a vote be changed' })
	@Post('/:id/vote')
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ whitelist: true, transform: true })
	async vote(@Param('id', UUIDValidationPipe) id: ID, @Body() input: VotePollDTO): Promise<IPollView> {
		return await this.pollService.vote(id, input);
	}

	@ApiOperation({ summary: 'Close a poll: it takes no more votes' })
	@ApiResponse({ status: HttpStatus.OK })
	@Post('/:id/close')
	@HttpCode(HttpStatus.OK)
	async close(@Param('id', UUIDValidationPipe) id: ID): Promise<IPollView> {
		return await this.pollService.close(id);
	}

	@ApiOperation({ summary: 'Withdraw a poll from its record' })
	@ApiResponse({ status: HttpStatus.NO_CONTENT })
	@Delete('/:id')
	@HttpCode(HttpStatus.NO_CONTENT)
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<void> {
		await this.pollService.delete(id);
	}
}
