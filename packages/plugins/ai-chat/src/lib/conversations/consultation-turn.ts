import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ICompanyConsultation } from '@gauzy/contracts';
import { AiChatToolRegistry, type IAiChatConsultationTurn } from '../tools/tool-registry';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const TYPE = 'data-consultation';

/** The transient wire part is never valid input to normal model calls, history or analysis. */
export function containsConsultation(messages: unknown[]): boolean {
	return messages.some((message) => {
		const item = message as { type?: string; parts?: Array<{ type?: string }> };
		return item?.type === TYPE || (Array.isArray(item?.parts) && item.parts.some((part) => part?.type === TYPE));
	});
}

export type ConsultationInput = Omit<IAiChatConsultationTurn, 'checkAccess'> & { authorize(): boolean };

export function parseQuestion(body: unknown): { requestId: string; question: string } {
	const input = body as { requestId?: string; question?: string };
	if (
		!input ||
		Object.keys(input).some((k) => k !== 'question' && k !== 'requestId') ||
		typeof input.requestId !== 'string' ||
		!UUID.test(input.requestId) ||
		typeof input.question !== 'string' ||
		!input.question.trim() ||
		input.question.length > 4000
	)
		throw new BadRequestException();
	return { requestId: input.requestId, question: input.question.trim() };
}

/** A fresh browser conversation has a UUID before the first saved chat turn. Never create it here. */
export async function runConsultation(
	input: ConsultationInput,
	ownership: () => Promise<'new' | 'owned' | 'denied'>
): Promise<ICompanyConsultation> {
	const { authorize, ...turn } = input;
	const tool = AiChatToolRegistry.resolveConsultation();
	if (!tool) throw new NotFoundException();
	if (!turn.userId || !turn.tenantId || !UUID.test(turn.conversationId) || !UUID.test(turn.organizationId))
		throw new ForbiddenException();
	let saved = false;
	const checkAccess = async () => {
		turn.signal.throwIfAborted();
		if (!authorize() || AiChatToolRegistry.resolveConsultation() !== tool) throw new ForbiddenException();
		const state = await ownership();
		if (!authorize() || AiChatToolRegistry.resolveConsultation() !== tool) throw new ForbiddenException();
		if (state === 'denied' || (saved && state !== 'owned')) throw new NotFoundException();
		saved = state === 'owned';
		turn.signal.throwIfAborted();
	};
	await checkAccess();
	const answer = await tool({ ...turn, checkAccess });
	await checkAccess();
	return answer;
}

/** One terminal UI stream part. No tool arguments, provider text, partial answer or resume token. */
export function consultationStream(requestId: string, result: ICompanyConsultation): string {
	const part = {
		type: TYPE,
		id: requestId,
		transient: true,
		data: {
			answer: result.answer,
			evidence: result.evidence.map(({ source, recordId, observedAt }) => ({ source, recordId, observedAt }))
		}
	};
	return 'data: ' + JSON.stringify(part) + '\n\ndata: [DONE]\n\n';
}
