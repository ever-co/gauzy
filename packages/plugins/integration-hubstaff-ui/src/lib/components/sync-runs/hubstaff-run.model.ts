import {
	HubstaffAuthorizationState,
	HubstaffRunOutcome,
	HubstaffSyncMode,
	IHubstaffRun,
	IHubstaffSyncState
} from '@gauzy/contracts';

/** Where the texts of the Hubstaff page are. */
export const HUBSTAFF_I18N = 'INTEGRATIONS.HUBSTAFF_PAGE';

/** How often a live run is read again. */
export const HUBSTAFF_RUN_POLL_MS = 5_000;

/** How long one read of a run may take: a read that never answers counts as a failed one. */
export const HUBSTAFF_RUN_READ_TIMEOUT_MS = 20_000;

/** Failed reads in a row after which the panel says that the progress cannot be read; it goes on trying. */
export const HUBSTAFF_RUN_READ_FAILURES = 3;

/** How an outcome looks: the text says it, the color repeats it. */
export type HubstaffRunTone = 'live' | 'success' | 'warning' | 'danger' | 'muted';

/** The steps of a run the page has a text for, as the server names them. */
const STEPS: ReadonlySet<string> = new Set([
	'projects',
	'clients',
	'tasks',
	'time',
	'activities',
	'screenshots',
	'finish'
]);

/** The kinds of record a run counts, in the order the page lists them. */
const COUNTS = ['project', 'client', 'task', 'activity', 'application', 'url', 'screenshot'] as const;

/** The kinds of record a run lists as not imported. */
const ISSUE_KINDS: Readonly<Record<string, string>> = { TimeLog: 'TIME_LOG', Client: 'CLIENT' };

/** Why a record was not imported, as the server says it, and the text that explains it. */
const ISSUE_REASONS: Readonly<Record<string, string>> = {
	'not-imported-here': 'NOT_IMPORTED_HERE',
	locked: 'LOCKED',
	edited: 'EDITED',
	'slots-not-saved': 'SLOTS_NOT_SAVED',
	'several-contacts-have-its-name': 'SEVERAL_CONTACTS',
	'linking-not-confirmed': 'LINKING_NOT_CONFIRMED'
};

const TONES: Readonly<Record<HubstaffRunOutcome, HubstaffRunTone>> = {
	[HubstaffRunOutcome.SUCCEEDED]: 'success',
	[HubstaffRunOutcome.RATE_LIMITED]: 'warning',
	[HubstaffRunOutcome.AUTHORIZATION_EXPIRED]: 'warning',
	[HubstaffRunOutcome.CANCELLED]: 'muted',
	[HubstaffRunOutcome.FAILED]: 'danger'
};

/** Whether a run is still going: the server gives an outcome to every run that is not. */
export function isLiveRun(run: Pick<IHubstaffRun, 'outcome'>): boolean {
	return !run.outcome;
}

/** The key of a step's text; none for a step the page does not know. */
function stepKeyOf(step: string | undefined): string | null {
	return step && STEPS.has(step) ? `${HUBSTAFF_I18N}.RUNS.STEPS.${step.toUpperCase()}` : null;
}

/** The key of the step a failed run stopped at; none for any other run. */
export function stoppedAtKeyOf(run: Pick<IHubstaffRun, 'outcome' | 'step'>): string | null {
	return run.outcome === HubstaffRunOutcome.FAILED ? stepKeyOf(run.step) : null;
}

/** The key of the text that says where a run is, or how it ended. */
export function statusKeyOf(run: IHubstaffRun, canceling = false): string {
	if (run.outcome) {
		return `${HUBSTAFF_I18N}.RUNS.OUTCOMES.${run.outcome}`;
	}
	if (canceling || run.status === 'COMPENSATING') {
		return `${HUBSTAFF_I18N}.RUNS.CANCELING`;
	}
	if (run.status === 'PENDING') {
		return `${HUBSTAFF_I18N}.RUNS.WAITING`;
	}
	return stepKeyOf(run.step) ?? `${HUBSTAFF_I18N}.RUNS.RUNNING`;
}

export function toneOf(run: Pick<IHubstaffRun, 'outcome'>): HubstaffRunTone {
	return run.outcome ? (TONES[run.outcome] ?? 'muted') : 'live';
}

/** What a run imported, in one order: a kind the page has no text for is listed last, under its own name. */
export function countsOf(
	run: Pick<IHubstaffRun, 'counts'>
): Array<{ kind: string; key: string | null; count: number }> {
	const counts = run.counts ?? {};
	const known: string[] = [...COUNTS];
	const others = Object.keys(counts).filter((kind) => !known.includes(kind));
	return [...known, ...others]
		.filter((kind) => counts[kind] > 0)
		.map((kind) => ({
			kind,
			key: known.includes(kind) ? `${HUBSTAFF_I18N}.RUNS.COUNTS.${kind.toUpperCase()}` : null,
			count: counts[kind]
		}));
}

/** How many records a run did not import: those it lists and those it only counts. */
export function issueCountOf(run: Pick<IHubstaffRun, 'issues' | 'issuesNotListed'>): number {
	return (run.issues?.length ?? 0) + (run.issuesNotListed ?? 0);
}

/** The key of the kind of a record that was not imported; none for a kind the page does not know. */
export function issueKindKeyOf(entity: string): string | null {
	return ISSUE_KINDS[entity] ? `${HUBSTAFF_I18N}.ISSUES.KINDS.${ISSUE_KINDS[entity]}` : null;
}

/** The key of the reason a record was not imported; none for a reason the page does not know. */
export function issueReasonKeyOf(reason: string): string | null {
	return ISSUE_REASONS[reason] ? `${HUBSTAFF_I18N}.ISSUES.REASONS.${ISSUE_REASONS[reason]}` : null;
}

/**
 * A day of a run, `YYYY-MM-DD`, as that day in the reader's time zone, for the date pipe: its noon, so that it stays
 * that day where the dates are written in a zone some hours away from the browser's.
 */
export function localDayOf(day: string | undefined): Date | null {
	const [year, month, date] = (day ?? '').split('-').map(Number);
	return year && month && date ? new Date(year, month - 1, date, 12) : null;
}

/** A date as the day a run is asked with, `YYYY-MM-DD`, in the reader's time zone. */
export function dayOf(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Whether Hubstaff refused to renew the connection's authorization. */
export function isAuthorizationExpired(state: IHubstaffSyncState | null): boolean {
	return state?.authorizationState === HubstaffAuthorizationState.EXPIRED;
}

/**
 * The last day read by the run a new run may continue from, so that its days may be left out: the connection reads the
 * changes since the last run, and one succeeded for the same Hubstaff organization. None when the days are needed.
 *
 * The connection keeps where that run stopped reading: the moment it started, or, for a run of days gone by, the start
 * of the day after its last one. The days of a run are UTC days, as the server reads them.
 */
export function continuesFrom(state: IHubstaffSyncState | null, hubstaffOrganizationId: string | null): Date | null {
	if (!state?.timeWatermark || state.syncMode !== HubstaffSyncMode.CHANGES) {
		return null;
	}
	const read = state.hubstaffOrganizationId;
	if (read && read !== hubstaffOrganizationId) {
		return null;
	}
	const lastInstantRead = new Date(new Date(state.timeWatermark).getTime() - 1);
	return localDayOf(lastInstantRead.toISOString().slice(0, 10));
}
