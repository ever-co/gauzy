import { ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import {
	CHAT_GROUP_MAX_MEMBERS,
	ChatActionEnum,
	ChatConversationKindEnum,
	ChatMemberRoleEnum,
	IChatRights,
	ID,
	PermissionsEnum
} from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { ChatConversation } from '../entities/chat-conversation.entity';
import { ChatMember } from '../entities/chat-member.entity';
import { CHAT_DEFAULT_POLICY, ChatPersonKind, ChatRole, decide } from './chat-rules.service';

/** Who is calling, read from the credential and never from a body. */
export interface IChatCaller {
	tenantId: ID;
	organizationId: ID | null;
	userId: ID;
	employeeId: ID | null;
	/** Holds `CHAT_MANAGE`: manages categories and any conversation, deletes any message. */
	canManage: boolean;
}

/**
 * The access rules every chat read and write goes through.
 *
 * - The caller is the credential's user; their employee record is what memberships are keyed by.
 * - A conversation the caller is not a member of reads as **not found** (never "forbidden": a non-member learns
 *   nothing about a private conversation's existence), except for `CHAT_MANAGE` holders on channels.
 * - A conversation is managed by its managers (the creator is one) and by `CHAT_MANAGE` holders.
 *
 * Who may do what is decided by the rules of `chat-rules.service.ts`; this service says who the caller is to them, and
 * answers a refusal the way every chat route does.
 */
@Injectable()
export class ChatAccessService {
	constructor(private readonly dataSource: DataSource) {}

	/**
	 * The caller of a chat route, who must hold `CHAT_VIEW`.
	 *
	 * Every chat route needs `CHAT_VIEW`, a write needs its own permission (`CHAT_SEND`, `CHAT_MANAGE`) as well. The
	 * permission guard reads a route's permissions as alternatives and the handler's `@Permissions` replace the
	 * controller's, so a write route only asks for the write permission: a role whose `CHAT_VIEW` was taken away
	 * could still send, create conversations and read back what it wrote. `CHAT_VIEW` is checked here, where every
	 * route — REST and GraphQL — reads its caller, so no write route can leave it out (the way the order transaction
	 * route checks its second grant in its body).
	 *
	 * @throws ForbiddenException when the caller lacks `CHAT_VIEW`.
	 */
	caller(): IChatCaller {
		const tenantId = RequestContext.currentTenantId();
		const userId = RequestContext.currentUserId();
		if (!tenantId || !userId) {
			throw new UnauthorizedException('Chat needs a signed-in user of a tenant.');
		}
		if (!RequestContext.hasPermission(PermissionsEnum.CHAT_VIEW)) {
			throw new ForbiddenException(`Chat needs ${PermissionsEnum.CHAT_VIEW}.`);
		}
		return {
			tenantId,
			organizationId: RequestContext.currentOrganizationId() ?? null,
			userId,
			employeeId: RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId ?? null,
			canManage: RequestContext.hasPermission(PermissionsEnum.CHAT_MANAGE)
		};
	}

	/** The caller as an employee; a user without an employee record cannot take part in chat. */
	employeeCaller(): IChatCaller & { employeeId: ID } {
		const caller = this.caller();
		if (!caller.employeeId) {
			throw new ForbiddenException('Only an employee can take part in chat.');
		}
		return caller as IChatCaller & { employeeId: ID };
	}

	/**
	 * A conversation of the caller's tenant — and of the caller's organization, when the request is scoped to one
	 * and the conversation belongs to one — or not found. The platform's organization boundary applies to every
	 * lookup, so an employee of one organization never joins or reads another organization's channel.
	 */
	async conversation(tenantId: ID, id: ID, organizationId: ID | null = null): Promise<ChatConversation> {
		const conversation = await this.dataSource.getRepository(ChatConversation).findOne({ where: { id, tenantId } });
		if (!conversation || (organizationId && conversation.organizationId && String(conversation.organizationId) !== String(organizationId))) {
			throw new NotFoundException('The requested record was not found');
		}
		return conversation;
	}

	/** The caller's active membership of a conversation, or null. */
	async membership(conversationId: ID, caller: IChatCaller, manager?: EntityManager): Promise<ChatMember | null> {
		if (!caller.employeeId) return null;
		return (manager ?? this.dataSource).getRepository(ChatMember).findOne({
			where: { conversationId, employeeId: caller.employeeId, tenantId: caller.tenantId, leftAt: IsNull() }
		});
	}

	/**
	 * The conversation and the caller's membership, or not found. A `CHAT_MANAGE` holder reads a channel they are
	 * not in (to manage it); a direct or group conversation is its members' only.
	 */
	async requireMember(conversationId: ID, caller: IChatCaller): Promise<{ conversation: ChatConversation; member: ChatMember | null }> {
		const conversation = await this.conversation(caller.tenantId, conversationId, caller.organizationId);
		const member = await this.membership(conversationId, caller);
		if (!this.allows(ChatActionEnum.READ, caller, conversation, member)) {
			throw new NotFoundException('The requested record was not found');
		}
		return { conversation, member };
	}

	/** The conversation when the caller may manage it (manager, creator or `CHAT_MANAGE`), else forbidden / not found. */
	async requireManager(conversationId: ID, caller: IChatCaller): Promise<{ conversation: ChatConversation; member: ChatMember | null }> {
		const { conversation, member } = await this.requireMember(conversationId, caller);
		if (!this.allows(ChatActionEnum.UPDATE, caller, conversation, member)) {
			throw new ForbiddenException('Only a manager of this conversation can do that.');
		}
		return { conversation, member };
	}

	/**
	 * What the caller may do in a conversation as it is now, or not found when they may not read it.
	 *
	 * An action is listed when the rules allow it and the caller could call its route: every write needs `CHAT_SEND`,
	 * and a reaction is an employee's. A full group takes nobody else, whoever asks. Exporting is never listed: no route
	 * exports messages.
	 */
	async rights(conversationId: ID, caller: IChatCaller): Promise<IChatRights> {
		const { conversation, member } = await this.requireMember(conversationId, caller);
		const canSend = RequestContext.hasPermission(PermissionsEnum.CHAT_SEND);
		const canCall = (action: ChatActionEnum): boolean => {
			switch (action) {
				case ChatActionEnum.READ:
					return true;
				case ChatActionEnum.REACT:
					return canSend && !!caller.employeeId;
				case ChatActionEnum.EXPORT:
					return false;
				default:
					return canSend;
			}
		};
		const allowed = Object.values(ChatActionEnum).filter(
			(action) => canCall(action) && this.allows(action, caller, conversation, member)
		);
		// The members are read only for someone who could add to them.
		const isFull =
			allowed.includes(ChatActionEnum.ADD_MEMBERS) && (await this.isFull(caller.tenantId, conversation));
		const actions = isFull ? allowed.filter((action) => action !== ChatActionEnum.ADD_MEMBERS) : allowed;
		return { conversationId: conversation.id as ID, actions };
	}

	/** Whether a group has as many active members as it may hold, so that adding a person is refused. */
	private async isFull(tenantId: ID, conversation: ChatConversation): Promise<boolean> {
		if (conversation.kind !== ChatConversationKindEnum.GROUP) return false;
		const active = await this.members(tenantId, conversation.id as ID);
		return active.length >= CHAT_GROUP_MAX_MEMBERS;
	}

	/** The active members of a conversation. */
	async members(tenantId: ID, conversationId: ID, manager?: EntityManager): Promise<ChatMember[]> {
		return (manager ?? this.dataSource).getRepository(ChatMember).find({
			where: { conversationId, tenantId, leftAt: IsNull() },
			order: { joinedAt: 'ASC' }
		});
	}

	/** What the rules answer for the caller. */
	private allows(action: ChatActionEnum, caller: IChatCaller, conversation: ChatConversation, member: ChatMember | null): boolean {
		const personKind = caller.canManage ? ChatPersonKind.ADMINISTRATOR : ChatPersonKind.EMPLOYEE;
		return decide(personKind, this.roleOf(caller, conversation, member), conversation, CHAT_DEFAULT_POLICY, action);
	}

	/** Where the caller stands in a conversation: its creator manages it while they are in it. */
	private roleOf(caller: IChatCaller, conversation: ChatConversation, member: ChatMember | null): ChatRole {
		if (!member) return ChatRole.NONE;
		const isCreator = !!caller.employeeId && String(conversation.createdByEmployeeId ?? '') === String(caller.employeeId);
		return isCreator || member.role === ChatMemberRoleEnum.MANAGER ? ChatRole.MANAGER : ChatRole.MEMBER;
	}
}
