import {
	AfterViewInit,
	ChangeDetectionStrategy,
	ChangeDetectorRef,
	Component,
	EventEmitter,
	inject,
	Input,
	Output,
	ViewChild
} from '@angular/core';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { PasswordFormFieldComponent } from '../password/password.component';
import { CurrentEmailCodeFormFieldComponent } from './current-email-code.component';
import { CurrentPasswordPrompt } from './current-password-prompt';

/**
 * The "Current password" field a form shows beside its Save button while `prompt.isOpen`, or the emailed code instead.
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

	@ViewChild(PasswordFormFieldComponent) passwordField?: PasswordFormFieldComponent;
	@ViewChild(CurrentEmailCodeFormFieldComponent) emailCodeField?: CurrentEmailCodeFormFieldComponent;

	private readonly _changeDetector = inject(ChangeDetectorRef);

	get reasonKey(): string {
		let reason = 'REQUIRED';
		if (this.prompt.isRefused) {
			reason = 'INVALID';
		}
		if (this.prompt.usesEmailCode) {
			return `PROFILE_PAGE.CURRENT_PASSWORD.CODE_${reason}`;
		}
		if (this.prompt.canSwitch) {
			return `PROFILE_PAGE.CURRENT_PASSWORD.${reason}_OR_CODE`;
		}
		return `PROFILE_PAGE.CURRENT_PASSWORD.${reason}`;
	}

	get switchKey(): string {
		if (this.prompt.usesEmailCode) {
			return 'PROFILE_PAGE.CURRENT_PASSWORD.USE_PASSWORD';
		}
		return 'PROFILE_PAGE.CURRENT_PASSWORD.USE_CODE';
	}

	private get _input(): HTMLInputElement {
		const field = this.emailCodeField ?? this.passwordField;
		return field.inputRef.nativeElement;
	}

	ngAfterViewInit(): void {
		this._focus();
		this.prompt.asked$.pipe(untilDestroyed(this)).subscribe(() => this._focus());
	}

	onEnter(event: Event): void {
		// Enter on a button of the field (show the text, send a code) does what the button says, it does not save.
		if (event.target !== this._input) {
			return;
		}
		// A form with a submit button would send the save a second time.
		event.preventDefault();
		this.confirmed.emit();
	}

	private _focus(): void {
		// The input of the way just picked is not drawn yet.
		this._changeDetector.detectChanges();
		this._input.focus();
	}
}
