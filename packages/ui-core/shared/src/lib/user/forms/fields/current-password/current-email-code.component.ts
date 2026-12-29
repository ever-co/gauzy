import { ChangeDetectionStrategy, Component, ElementRef, inject, Input, signal, ViewChild } from '@angular/core';
import { FormControl } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AuthService, UsersService } from '@gauzy/ui-core/core';

const TOO_MANY_REQUESTS = 429;

/** What became of the last code asked for. */
type CodeDelivery = 'none' | 'sending' | 'sent' | 'failed' | 'too-often';

/** The sentence above the input for each of them. */
const DELIVERY_KEYS: Record<CodeDelivery, string> = {
	none: 'PROFILE_PAGE.CURRENT_PASSWORD.CODE_GOES_TO',
	sending: 'PROFILE_PAGE.CURRENT_PASSWORD.CODE_GOES_TO',
	sent: 'PROFILE_PAGE.CURRENT_PASSWORD.CODE_SENT',
	failed: 'PROFILE_PAGE.CURRENT_PASSWORD.CODE_NOT_SENT',
	'too-often': 'PROFILE_PAGE.CURRENT_PASSWORD.CODE_TOO_OFTEN'
};

/**
 * The code that confirms a change of one's own email or password, with the button that sends it. It is the sign-in
 * code, and it goes to the address the account has now, never to the new one typed in the form.
 */
@Component({
	selector: 'ngx-current-email-code-form-field',
	templateUrl: './current-email-code.component.html',
	styleUrls: ['./current-email-code.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class CurrentEmailCodeFormFieldComponent {
	private readonly _authService = inject(AuthService);
	private readonly _usersService = inject(UsersService);

	@Input() ctrl: FormControl<string>;

	@ViewChild('input') inputRef: ElementRef<HTMLInputElement>;

	readonly address = signal('');
	readonly delivery = signal<CodeDelivery>('none');

	constructor() {
		// A failure here shows when the person asks for the code, which reads the address again.
		this._readAddress().catch(() => undefined);
	}

	get deliveryKey(): string {
		return DELIVERY_KEYS[this.delivery()];
	}

	get isFailed(): boolean {
		return this.delivery() === 'failed' || this.delivery() === 'too-often';
	}

	get sendKey(): string {
		if (this.delivery() === 'sent') {
			return 'PROFILE_PAGE.CURRENT_PASSWORD.SEND_CODE_AGAIN';
		}
		return 'PROFILE_PAGE.CURRENT_PASSWORD.SEND_CODE';
	}

	async sendCode(): Promise<void> {
		// The button stays enabled meanwhile: disabling it would take the keyboard focus away.
		if (this.delivery() === 'sending') {
			return;
		}
		this.delivery.set('sending');
		try {
			const email = await this._readAddress();
			await firstValueFrom(this._authService.sendSigninCode({ email, codeOnly: true }));
			this.delivery.set('sent');
			this.inputRef.nativeElement.focus();
		} catch (error) {
			if (error?.status === TOO_MANY_REQUESTS) {
				this.delivery.set('too-often');
				return;
			}
			this.delivery.set('failed');
		}
	}

	private async _readAddress(): Promise<string> {
		const { email } = await this._usersService.getMe();
		this.address.set(email);
		return email;
	}
}
