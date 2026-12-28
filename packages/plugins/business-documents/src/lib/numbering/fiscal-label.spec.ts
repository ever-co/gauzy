// The core barrel boots the whole application graph; the fiscal label reaches only its day rules.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/recurrence/recurrence.rules'));

import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { DOCUMENT_FISCAL_CALENDAR, IDocumentFiscalCalendar } from '../business-documents.types';
import { FiscalLabelService, fiscalYearFromStartDate } from './fiscal-label';

const ORGANIZATION = { id: 'organization-1', fiscalStartDate: new Date('2026-04-01T00:00:00.000Z') };

/** The service as Nest builds it, with or without a fiscal calendar bound. */
async function fiscalLabels(calendar?: IDocumentFiscalCalendar): Promise<FiscalLabelService> {
	const module = await Test.createTestingModule({
		providers: [
			FiscalLabelService,
			...(calendar ? [{ provide: DOCUMENT_FISCAL_CALENDAR, useValue: calendar }] : [])
		]
	}).compile();
	return module.get(FiscalLabelService);
}

describe('fiscal year from the organization fiscal start date', () => {
	it.each([
		// From April 1: the same day and month each year, before and after the year the date was stored with.
		['2026-04-01', '2026-03-31', '2026', '2025-04-01'],
		['2026-04-01', '2026-04-01', '2027', '2026-04-01'],
		['2026-04-01', '2027-03-31', '2027', '2026-04-01'],
		['2026-04-01', '2019-12-31', '2020', '2019-04-01'],
		['2026-04-01', '2031-04-01', '2032', '2031-04-01'],
		// From January 1: the calendar year.
		['2017-01-01', '2026-12-31', '2026', '2026-01-01'],
		['2017-01-01', '2027-01-01', '2027', '2027-01-01'],
		// From February 29: the last day of February in a year that has no 29th.
		['2024-02-29', '2027-02-27', '2027', '2026-02-28'],
		['2024-02-29', '2027-02-28', '2028', '2027-02-28'],
		['2024-02-29', '2028-02-28', '2028', '2027-02-28'],
		['2024-02-29', '2028-02-29', '2029', '2028-02-29']
	])('from %s, puts %s in %s, started on %s', (fiscalStartDate, day, label, startOn) => {
		expect(fiscalYearFromStartDate(new Date(`${fiscalStartDate}T00:00:00.000Z`), day)).toEqual({ label, startOn });
		expect(fiscalYearFromStartDate(fiscalStartDate, day)).toEqual({ label, startOn });
	});

	it.each([undefined, null, '', 'not a date', new Date(Number.NaN)])(
		'takes the calendar year for the start date %p',
		(fiscalStartDate) => {
			expect(fiscalYearFromStartDate(fiscalStartDate, '2026-08-20')).toEqual({
				label: '2026',
				startOn: '2026-01-01'
			});
		}
	);

	it('refuses a day that does not exist', () => {
		expect(() => fiscalYearFromStartDate(ORGANIZATION.fiscalStartDate, '2026-02-30')).toThrow(RangeError);
	});
});

describe('FiscalLabelService', () => {
	it('counts the year from the organization fiscal start date with no calendar bound', async () => {
		const labels = await fiscalLabels();

		await expect(labels.fiscalYearOf(ORGANIZATION, '2026-12-31')).resolves.toEqual({
			label: '2027',
			startOn: '2026-04-01'
		});
	});

	it('takes the year of the bound calendar, asked for the organization and the day', async () => {
		const fiscalYearOf = jest.fn(async () => ({ label: 'FY26', startOn: '2026-10-01' }));
		const labels = await fiscalLabels({ fiscalYearOf });

		await expect(labels.fiscalYearOf(ORGANIZATION, '2026-12-31')).resolves.toEqual({
			label: 'FY26',
			startOn: '2026-10-01'
		});
		expect(fiscalYearOf).toHaveBeenCalledWith('organization-1', '2026-12-31');
	});

	it('falls back to the fiscal start date for a day the bound calendar has no year for', async () => {
		const labels = await fiscalLabels({ fiscalYearOf: async () => null });

		await expect(labels.fiscalYearOf(ORGANIZATION, '2026-03-31')).resolves.toEqual({
			label: '2026',
			startOn: '2025-04-01'
		});
	});

	it('refuses a day that does not exist without asking the calendar', async () => {
		const fiscalYearOf = jest.fn(async () => ({ label: 'FY26', startOn: '2026-10-01' }));
		const labels = await fiscalLabels({ fiscalYearOf });

		await expect(labels.fiscalYearOf(ORGANIZATION, '2026-02-30')).rejects.toThrow('is not a day: 2026-02-30');
		expect(fiscalYearOf).not.toHaveBeenCalled();
	});

	it('lets a failing calendar fail the numbering instead of guessing a label', async () => {
		const labels = await fiscalLabels({
			fiscalYearOf: async () => {
				throw new Error('calendar unavailable');
			}
		});

		await expect(labels.fiscalYearOf(ORGANIZATION, '2026-12-31')).rejects.toThrow('calendar unavailable');
	});
});
