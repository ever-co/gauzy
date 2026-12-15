/** A single approved answer. No session tokens or conversation history cross this boundary. */
export interface ICompanyConsultation {
	answer: string | null;
	evidence: Array<{ source: string; recordId: string; observedAt: number }>;
}
