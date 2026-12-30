/** A single approved answer. No session tokens or conversation history cross this boundary. */
export interface ICompanyConsultation {
	answer: string | null;
	evidence: Array<{ source: string; recordId: string; observedAt: number }>;
}

/** Only this organization's available profiles and the current application link are visible. */
export interface ICompanyProfileSelection {
	revision: number;
	policy: string;
	enabled: boolean;
	profiles: string[];
}

export interface ICompanyProfiles extends ICompanyProfileSelection {
	available: string[];
}

/** A short-lived approval is bound to the exact title, audience, organization and member. */
export interface ICompanyTitlePreview {
	title: string | null;
	roles: string[];
	approval: string;
}
