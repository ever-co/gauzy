import { HttpErrorResponse } from '@angular/common/http';
import { ISequence, SequenceResetPolicy } from '@gauzy/contracts';

/** The largest value the API's counter column holds. */
export const COUNTER_MAX = 2_147_483_647;

/**
 * The most digits a number is shown or edited with: a document stores at most 64 characters. The API has no limit of its
 * own, and a series stored with a huge one must not hang the page that can correct it.
 */
export const DIGITS_MAX = 64;

/** The members of a series an edit may change; the API refuses every other one. */
export type SeriesConfiguration = Required<
	Pick<ISequence, 'prefix' | 'padding' | 'step' | 'resetPolicy' | 'description' | 'isActive'>
>;

/** The members an edit states. */
export type SeriesChanges = Partial<SeriesConfiguration>;

/** The reset policies in the order the page offers them. */
export const RESET_POLICIES: readonly SequenceResetPolicy[] = [
	SequenceResetPolicy.NEVER,
	SequenceResetPolicy.YEARLY,
	SequenceResetPolicy.MONTHLY,
	SequenceResetPolicy.DAILY
];

/** The configuration of a stored series, with the API's defaults for what it left empty. */
export function configurationOf(series: ISequence): SeriesConfiguration {
	return {
		prefix: series.prefix ?? '',
		padding: series.padding ?? 0,
		step: series.step ?? 1,
		resetPolicy: series.resetPolicy ?? SequenceResetPolicy.NEVER,
		description: series.description ?? '',
		isActive: series.isActive !== false
	};
}

/** What an edit changes, so that a member another person changed meanwhile is not written back. */
export function changesOf(series: ISequence, edited: SeriesConfiguration): SeriesChanges {
	const stored = configurationOf(series);
	const members = Object.keys(stored) as (keyof SeriesConfiguration)[];
	return Object.fromEntries(
		members.filter((member) => edited[member] !== stored[member]).map((member) => [member, edited[member]])
	);
}

/**
 * A number as the API formats it: the prefix, then the value filled with zeros to the digits of the series. Where that
 * is more than {@link DIGITS_MAX}, an ellipsis stands for the zeros left out.
 */
export function formatNumber(series: Pick<ISequence, 'prefix' | 'padding'>, value: number): string {
	const digits = Math.max(0, series.padding ?? 0);
	const omitted = digits > DIGITS_MAX ? '…' : '';
	return `${series.prefix ?? ''}${omitted}${String(value).padStart(Math.min(digits, DIGITS_MAX), '0')}`;
}

/** The start of the period a moment falls in. Periods are counted in UTC, as the API counts them. */
function periodStart(policy: SequenceResetPolicy, at: Date): number {
	const year = at.getUTCFullYear();
	switch (policy) {
		case SequenceResetPolicy.YEARLY:
			return Date.UTC(year, 0, 1);
		case SequenceResetPolicy.MONTHLY:
			return Date.UTC(year, at.getUTCMonth(), 1);
		default:
			return Date.UTC(year, at.getUTCMonth(), at.getUTCDate());
	}
}

/**
 * Whether the next document restarts the series: a period of its setting ended since the last restart. A series that
 * recorded no period yet only records one, and keeps its counter.
 */
export function isRestartDue(series: Pick<ISequence, 'resetPolicy' | 'lastResetAt'>, at: Date): boolean {
	const policy = series.resetPolicy ?? SequenceResetPolicy.NEVER;
	if (policy === SequenceResetPolicy.NEVER || !series.lastResetAt) return false;
	return new Date(series.lastResetAt).getTime() < periodStart(policy, at);
}

/** The value the next document gets: the stored counter, or 1 when a restart is due. */
export function nextValueOf(series: Pick<ISequence, 'nextValue' | 'resetPolicy' | 'lastResetAt'>, at: Date): number {
	return isRestartDue(series, at) ? 1 : series.nextValue;
}

/** The series whose key starts with the text, whatever the case it is typed in. */
export function withKeyPrefix(series: readonly ISequence[], text: string): ISequence[] {
	const prefix = text.trim().toLowerCase();
	return series.filter(({ key }) => key.toLowerCase().startsWith(prefix));
}

/**
 * Why the API refused a request, in its own words (joined when it states several), or `null` when it gave no reason or
 * failed. The machine code in front of a reason (`PRECONDITION_REQUIRED: …`) is not shown.
 */
export function refusalOf(error: unknown): string | null {
	const { status, error: body } = (error ?? {}) as Partial<HttpErrorResponse>;
	if (!status || status >= 500) return null;
	const message: unknown = body?.message;
	const reasons = (Array.isArray(message) ? message : [message]).filter(
		(part): part is string => typeof part === 'string'
	);
	const text = reasons.map((reason) => reason.replace(/^[A-Z][A-Z_]+:\s+/, '').trim());
	return text.filter(Boolean).join(' ') || null;
}
