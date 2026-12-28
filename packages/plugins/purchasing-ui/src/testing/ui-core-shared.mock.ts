import { Pipe, PipeTransform } from '@angular/core';

/**
 * Stands in for `@gauzy/ui-core/shared` in the specs of this plugin (`jest.mock`). The app's own pipe writes a date the
 * way the organization chose; here a date reads as its day.
 */
@Pipe({ name: 'dateFormat', standalone: true })
export class DateFormatPipe implements PipeTransform {
	transform(value: string | null | undefined): string {
		return value ? value.slice(0, 10) : '';
	}
}
