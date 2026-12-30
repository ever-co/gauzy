import type { ICompanyConsultation } from '@gauzy/contracts';

/** Accept only one transient part for this request, after a complete stream. Never retry or resume. */
export async function readConsultation(response: Response, requestId: string): Promise<ICompanyConsultation> {
	if (
		!response.ok ||
		response.redirected ||
		response.headers.get('content-type')?.split(';')[0] !== 'text/event-stream' ||
		!response.body
	)
		throw new Error();
	const reader = response.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let text = '';
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > 98304) throw new Error();
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
	} finally {
		await reader.cancel();
	}
	const match = /^data: ([^\n\r]+)\r?\n\r?\ndata: \[DONE\]\r?\n\r?\n$/.exec(text);
	if (!match) throw new Error();
	const part = JSON.parse(match[1]);
	if (part.type !== 'data-consultation' || part.transient !== true || part.id !== requestId) throw new Error();
	const { answer, evidence } = part.data;
	if (
		!Array.isArray(evidence) ||
		evidence.length > 50 ||
		(evidence.length === 0
			? answer !== null
			: typeof answer !== 'string' || !answer.trim() || answer.length > 16000)
	)
		throw new Error();
	const id = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;
	return {
		answer,
		evidence: evidence.map(({ source, recordId, observedAt }) => {
			if (
				typeof source !== 'string' ||
				!id.test(source) ||
				typeof recordId !== 'string' ||
				!id.test(recordId) ||
				!Number.isSafeInteger(observedAt) ||
				observedAt <= 0
			)
				throw new Error();
			return { source, recordId, observedAt };
		})
	};
}
