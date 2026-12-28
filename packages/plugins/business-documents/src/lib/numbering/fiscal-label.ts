import { Inject, Injectable, Optional } from '@nestjs/common';
import { IOrganization } from '@gauzy/contracts';
import { addDaysToDay, addMonthsToDay, isRealDay } from '@gauzy/core';
import { DOCUMENT_FISCAL_CALENDAR, IDocumentFiscalCalendar, IDocumentFiscalYear } from '../business-documents.types';

const MONTHS_PER_YEAR = 12;

/** The start of the fiscal year of an organization that stated none: the calendar year's. */
const CALENDAR_YEAR_START = '2000-01-01';

function yearOf(day: string): number {
	return Number(day.slice(0, 4));
}

function assertDay(day: string): void {
	if (!isRealDay(day)) {
		throw new RangeError(`The day of a fiscal year is not a day: ${String(day)}.`);
	}
}

/**
 * The day an organization's fiscal start date names, or the calendar year's start when it has none.
 *
 * The settings forms send the date alone, which is stored as midnight UTC, so the day is read in UTC.
 */
function fiscalStartDay(fiscalStartDate: Date | string | null | undefined): string {
	const instant = fiscalStartDate ? new Date(fiscalStartDate) : null;
	if (!instant || Number.isNaN(instant.getTime())) {
		return CALENDAR_YEAR_START;
	}
	return instant.toISOString().slice(0, 10);
}

/**
 * The fiscal year a day falls in, counted from an organization's fiscal start date: twelve months from the same day and
 * month each year, whatever year the date was stored with.
 *
 * It is labeled with the calendar year it ends in, so the year from 2026-07-01 to 2027-06-30 is `2027` and one that
 * starts on January 1 carries its own calendar year.
 *
 * @param fiscalStartDate The organization's `fiscalStartDate`; the calendar year is taken when there is none.
 * @param day The day, `YYYY-MM-DD`.
 * @throws RangeError when `day` is not a day.
 */
export function fiscalYearFromStartDate(
	fiscalStartDate: Date | string | null | undefined,
	day: string
): IDocumentFiscalYear {
	assertDay(day);
	const startDay = fiscalStartDay(fiscalStartDate);
	const startIn = (year: number) => addMonthsToDay(startDay, (year - yearOf(startDay)) * MONTHS_PER_YEAR);

	const calendarYear = yearOf(day);
	const startYear = day < startIn(calendarYear) ? calendarYear - 1 : calendarYear;
	const lastDay = addDaysToDay(startIn(startYear + 1), -1);

	return { label: lastDay.slice(0, 4), startOn: startIn(startYear) };
}

/** The fiscal years document numbers show: the organization's fiscal calendar, else its fiscal start date. */
@Injectable()
export class FiscalLabelService {
	constructor(
		@Optional() @Inject(DOCUMENT_FISCAL_CALENDAR) private readonly fiscalCalendar?: IDocumentFiscalCalendar
	) {}

	/**
	 * The fiscal year a day falls in for an organization.
	 *
	 * @param organization The organization the document belongs to, as its caller loaded it.
	 * @param day The day the document is numbered for, `YYYY-MM-DD`.
	 * @throws RangeError when `day` is not a day.
	 */
	async fiscalYearOf(
		organization: Pick<IOrganization, 'id' | 'fiscalStartDate'>,
		day: string
	): Promise<IDocumentFiscalYear> {
		assertDay(day);
		const fromCalendar = await this.calendarFiscalYear(organization, day);
		return fromCalendar ?? fiscalYearFromStartDate(organization.fiscalStartDate, day);
	}

	/** The fiscal year the bound calendar has for the day, or `null` with no calendar or no year for it. */
	private async calendarFiscalYear(
		organization: Pick<IOrganization, 'id'>,
		day: string
	): Promise<IDocumentFiscalYear | null> {
		if (!this.fiscalCalendar || !organization.id) {
			return null;
		}
		return this.fiscalCalendar.fiscalYearOf(organization.id, day);
	}
}
