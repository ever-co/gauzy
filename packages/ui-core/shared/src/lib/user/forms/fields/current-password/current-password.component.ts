import {
	AfterViewInit,
	ChangeDetectionStrategy,
	Component,
	EventEmitter,
	Input,
	Output,
	ViewChild
} from '@angular/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { PasswordFormFieldComponent } from '../password/password.component';
import { CurrentPasswordPrompt } from './current-password-prompt';

/**
 * The "Current password" field a form shows beside its Save button while `prompt.isOpen`.
 */
@UntilDestroy()
@Component({
	selector: 'ngx-current-password-form-field',
	templateUrl: './current-password.component.html',
	styleUrls: ['./current-password.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class CurrentPasswordFormFieldComponent implements AfterViewInit {
	@Input() prompt: CurrentPasswordPrompt;

	/** Enter was pressed in the field: the form sends its save, as its button does. */
	@Output() confirmed = new EventEmitter<void>();

	@ViewChild(PasswordFormFieldComponent) field: PasswordFormFieldComponent;

	get reasonKey(): string {
		if (this.prompt.isRefused) {
			return 'PROFILE_PAGE.CURRENT_PASSWORD.INVALID';
		}
		return 'PROFILE_PAGE.CURRENT_PASSWORD.REQUIRED';
	}

	ngAfterViewInit(): void {
		this._focus();
		this.prompt.asked$.pipe(untilDestroyed(this)).subscribe(() => this._focus());
	}

	onEnter(event: Event): void {
		// Enter on the show/hide button toggles the text, it does not save.
		if (event.target !== this.field.inputRef.nativeElement) {
			return;
		}
		// A form with a submit button would send the save a second time.
		event.preventDefault();
		this.confirmed.emit();
	}

	private _focus(): void {
		this.field.inputRef.nativeElement.focus();
	}
}
