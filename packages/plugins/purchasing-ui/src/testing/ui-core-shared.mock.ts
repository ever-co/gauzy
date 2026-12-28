import { Pipe, PipeTransform } from '@angular/core';

/**
 * Stands in for `@gauzy/ui-core/shared` in the specs of this plugin (`jest.mock`). The app's own pipe writes a date the
 * way the organization chose; here it reads as `YYYY-MM-DD`. Both show the day it is in the reader's time zone.
 */
@Pipe({ name: 'dateFormat', standalone: true })
export class DateFormatPipe implements PipeTransform {
	transform(value: Date | string | null | undefined): string {
		if (!value) {
			return '';
		}
		const date = new Date(value);
		const digits = (part: number) => String(part).padStart(2, '0');
		return `${date.getFullYear()}-${digits(date.getMonth() + 1)}-${digits(date.getDate())}`;
	}
}
