import { NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { filter, Observable } from 'rxjs';
import { ConfirmComponent } from '@gauzy/ui-core/shared';

/** Asks before a change that is not undone by one click, in the app's own dialog; answers only when it is confirmed. */
export function confirmChange(
	dialogs: NbDialogService,
	translate: TranslateService,
	question: { titleKey: string; messageKey: string; yesKey: string; params?: Record<string, unknown> }
): Observable<unknown> {
	return dialogs
		.open(ConfirmComponent, {
			context: {
				data: {
					title: translate.instant(question.titleKey, question.params),
					message: translate.instant(question.messageKey, question.params),
					yesText: translate.instant(question.yesKey),
					noText: translate.instant('BUTTONS.CANCEL')
				}
			}
		})
		.onClose.pipe(filter((isConfirmed) => isConfirmed === true));
}
