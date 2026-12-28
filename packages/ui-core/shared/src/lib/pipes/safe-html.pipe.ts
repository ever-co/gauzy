import { Pipe, PipeTransform, inject } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { toInertHtml } from '@gauzy/ui-core/common';

@Pipe({
	name: 'safeHtml',
	standalone: true
})
export class SafeHtmlPipe implements PipeTransform {
	private readonly sanitizer = inject(DomSanitizer);

	/**
	 * Transforms a string into SafeHtml that keeps its styles, which Angular's own sanitizer would remove.
	 *
	 * Scripts, event handlers, embedded pages and script links are left out first, see `toInertHtml`.
	 *
	 * @param value should be a string
	 * @returns is safe string
	 */
	transform(value: string) {
		if (value) {
			return this.sanitizer.bypassSecurityTrustHtml(toInertHtml(value));
		}
	}
}
