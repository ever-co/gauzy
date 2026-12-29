import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpException,
	HttpStatus,
	NotFoundException,
	Param,
	Post,
	Query,
	Req,
	Res,
	ServiceUnavailableException,
	UseGuards
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsString, IsUUID, Length } from 'class-validator';
import type { Request, Response } from 'express';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { PermissionGuard, Permissions, RequestContext, TenantPermissionGuard, UUIDValidationPipe } from '@gauzy/core';
import { AiChatConversationService } from './ai-chat-conversation.service';
import { currentHistoryOwner } from './history-owner';
import { consultationStream, parseQuestion } from './consultation-turn';
import { AiChatToolRegistry } from '../tools/tool-registry';
import { AI_CHAT_CONSULTATION_LIMIT } from '../ai-usage-limits';

class ConsultationDto {
	@ApiProperty({ maxLength: 4000 })
	@IsString()
	@Length(1, 4000)
	question: string;

	@ApiProperty({ format: 'uuid' })
	@IsUUID()
	requestId: string;
}

/**
 * Per-user AI chat conversation history endpoints.
 *
 * All routes require the `AI_CHAT_ACCESS` permission (every chat user
 * manages their OWN history — no admin permission needed) and operate
 * within the current member's tenant and active organization. Personal
 * history is separate and requires an unscoped request.
 */
@ApiTags('AI Chat Plugin')
@UseGuards(TenantPermissionGuard, PermissionGuard)
@Permissions(PermissionsEnum.AI_CHAT_ACCESS)
@Controller('/ai-chat/conversations')
export class AiChatConversationController {
	constructor(private readonly aiChatConversationService: AiChatConversationService) {}

	/** A single authorized conversation tool turn, deliberately separate from model messages and history. */
	@ApiOperation({ summary: 'Consult an approved company source for this conversation' })
	@ApiBody({ type: ConsultationDto })
	@ApiResponse({ status: 200, description: 'One transient UI message part, followed by stream completion.' })
	@Throttle(AI_CHAT_CONSULTATION_LIMIT)
	@Post('/:id/consultations')
	async consult(
		@Param('id', UUIDValidationPipe) conversationId: string,
		@Query('organizationId') organizationId: string,
		@Req() request: Request,
		@Res() response: Response,
		@Body() body: ConsultationDto
	): Promise<void> {
		if (!AiChatToolRegistry.resolveConsultation()) throw new NotFoundException();
		if (request.headers['last-event-id'] !== undefined || typeof organizationId !== 'string')
			throw new BadRequestException();
		const input = parseQuestion(body);
		const userId = RequestContext.currentUserId();
		const tenantId = RequestContext.currentTenantId();
		// Pin the caller at entry. The tool repeats this check across awaits, including before releasing a result.
		// currentOrganizationId is the optional last selection. The tool checks live membership for the requested org.
		const authorize = () => {
			const organization = RequestContext.currentOrganizationId();
			return (
				process.env.GAUZY_AI_CHAT_ENABLED?.trim().toLowerCase() !== 'false' &&
				process.env.GAUZY_SI_CHAT_ENABLED === 'true' &&
				process.env.EVER_CONNECT_ENABLED === 'true' &&
				RequestContext.hasPermission(PermissionsEnum.AI_CHAT_ACCESS) &&
				userId === RequestContext.currentUserId() &&
				tenantId === RequestContext.currentTenantId() &&
				request.headers['tenant-id'] === tenantId &&
				request.headers['organization-id'] === organizationId &&
				(organization == null || organization === organizationId)
			);
		};
		const closed = new AbortController();
		const abort = () => closed.abort();
		response.once('close', abort);
		try {
			const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(8000)]);
			const result = await this.aiChatConversationService.consult({
				...input,
				userId,
				tenantId,
				organizationId,
				conversationId,
				authorize,
				signal
			});
			if (signal.aborted || response.destroyed || !authorize()) throw new ServiceUnavailableException();
			response
				.status(200)
				.set({
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'private, no-store, no-transform',
					'X-Accel-Buffering': 'no',
					'x-vercel-ai-ui-message-stream': 'v1'
				})
				.end(consultationStream(input.requestId, result));
		} catch (error) {
			if (closed.signal.aborted) return;
			if (error instanceof HttpException && [400, 403, 404, 429].includes(error.getStatus()))
				throw new HttpException('consultation_unavailable', error.getStatus());
			throw new ServiceUnavailableException('consultation_unavailable');
		} finally {
			response.off('close', abort);
		}
	}

	/**
	 * List the current user's conversations (newest first). Transcripts are
	 * not included — only id, title, and last-update time.
	 *
	 * @returns Conversation summaries for the current user.
	 */
	@ApiOperation({ summary: "List the current user's AI chat conversations (id, title, updatedAt)." })
	@ApiResponse({ status: HttpStatus.OK, description: 'Conversations retrieved successfully.' })
	@Get('/')
	async findAll(): Promise<Array<{ id: string; title: string; updatedAt: Date }>> {
		const { userId, tenantId, organizationId } = currentHistoryOwner();
		return this.aiChatConversationService.listForUser(userId, tenantId, undefined, organizationId);
	}

	/**
	 * Load one of the current user's conversations, including the parsed
	 * message transcript.
	 *
	 * @param id - The UUID of the conversation to load.
	 * @returns The conversation with its parsed `UIMessage[]` transcript.
	 */
	@ApiOperation({ summary: "Get one of the current user's AI chat conversations, with messages." })
	@ApiResponse({ status: HttpStatus.OK, description: 'Conversation retrieved successfully.' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@Get('/:id')
	async findById(
		@Param('id', UUIDValidationPipe) id: ID
	): Promise<{ id: string; title: string; messages: unknown[] }> {
		const { userId, tenantId, organizationId } = currentHistoryOwner();
		const conversation = await this.aiChatConversationService.getForUser(id, userId, tenantId, organizationId);
		if (!conversation) {
			throw new NotFoundException(`Conversation '${id}' was not found`);
		}
		return conversation;
	}

	/**
	 * Delete one of the current user's conversations.
	 *
	 * @param id - The UUID of the conversation to delete.
	 */
	@ApiOperation({ summary: "Delete one of the current user's AI chat conversations." })
	@ApiResponse({ status: HttpStatus.NO_CONTENT, description: 'The conversation has been successfully deleted.' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Record not found' })
	@HttpCode(HttpStatus.NO_CONTENT)
	@Delete('/:id')
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<void> {
		const { userId, tenantId, organizationId } = currentHistoryOwner();
		const deleted = await this.aiChatConversationService.deleteForUser(id, userId, tenantId, organizationId);
		if (!deleted) {
			throw new NotFoundException(`Conversation '${id}' was not found`);
		}
	}
}
