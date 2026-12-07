import dayjs from 'dayjs';
// jalaliday currently ships without TypeScript declarations.
// @ts-expect-error The package exposes a Day.js plugin at this subpath.
import jalaliday from 'jalaliday/dayjs';
import 'dayjs/locale/fa';

type CalendarAwareDayjs = typeof dayjs & {
	calendar: (calendar: 'jalali' | 'gregory') => void;
};

// Register once. The date-range picker and this helper share the root Day.js instance.
dayjs.extend(jalaliday as Parameters<typeof dayjs.extend>[0]);

/** Switch the shared date-picker calendar and locale with the selected UI language. */
export function setCalendarForLanguage(language: string): void {
	const languageCode = (language || 'en').split('-')[0].toLowerCase();
	const isPersian = languageCode === 'fa';
	dayjs.locale(isPersian ? 'fa' : 'en');
	(dayjs as CalendarAwareDayjs).calendar(isPersian ? 'jalali' : 'gregory');
}
