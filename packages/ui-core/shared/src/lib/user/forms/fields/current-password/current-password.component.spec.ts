import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { CurrentPasswordErrorCode } from '@gauzy/contracts';
import { AuthService, UsersService } from '@gauzy/ui-core/core';
import { CurrentPasswordPrompt } from './current-password-prompt';
import { CurrentPasswordFormFieldModule } from './current-password.module';

const refusal = (code: string) => ({ status: 400, error: { statusCode: 400, message: 'Refused', code } });
/** As an API that knows the emailed code answers. */
const refusalWithCode = (code: string) => {
	const { status, error } = refusal(code);
	return { status, error: { ...error, acceptsEmailCode: true } };
};

@Component({
	template: `
		<form (ngSubmit)="submits = submits + 1">
			@if (prompt.isOpen) {
				<ngx-current-password-form-field
					[prompt]="prompt"
					(confirmed)="confirmations = confirmations + 1"
				></ngx-current-password-form-field>
			}
			<button type="submit">Save</button>
		</form>
	`,
	imports: [CurrentPasswordFormFieldModule],
	changeDetection: ChangeDetectionStrategy.Eager
})
class HostComponent {
	readonly prompt = new CurrentPasswordPrompt();
	confirmations = 0;
	submits = 0;
}

describe('CurrentPasswordPrompt', () => {
	let prompt: CurrentPasswordPrompt;

	beforeEach(() => {
		prompt = new CurrentPasswordPrompt();
	});

	it('adds nothing to a save before the API asks, nor while the field is empty', () => {
		expect(prompt.isOpen).toBe(false);
		expect(prompt.proof).toEqual({});

		prompt.asksFor(refusal('CURRENT_PASSWORD_REQUIRED'));

		expect(prompt.isOpen).toBe(true);
		expect(prompt.proof).toEqual({});
	});

	it.each([
		['another refusal', { status: 400, error: { message: 'Email is taken', code: 'EMAIL_TAKEN' } }],
		['a refusal without a code', { status: 400, error: { message: ['email must be an email'] } }],
		['too many wrong passwords', { status: 429, error: { message: 'Too many failed attempts' } }],
		['a network failure', { status: 0, error: null }],
		['no error', undefined]
	])('leaves %s to the form', (_case, error) => {
		expect(prompt.asksFor(error)).toBe(false);
		expect(prompt.isOpen).toBe(false);
	});

	it('forgets the wrong password and marks the input until the next one is typed', () => {
		prompt.asksFor(refusal('CURRENT_PASSWORD_REQUIRED'));
		prompt.control.setValue('not-it');

		expect(prompt.asksFor(refusal('CURRENT_PASSWORD_INVALID'))).toBe(true);

		expect(prompt.isRefused).toBe(true);
		expect(prompt.control.value).toBe('');
		expect(prompt.control.invalid).toBe(true);
		prompt.control.setValue('the-right-one');
		expect(prompt.control.invalid).toBe(false);
		expect(prompt.proof).toEqual({ currentPassword: 'the-right-one' });
	});

	it('forgets the password once closed', () => {
		prompt.asksFor(refusal('CURRENT_PASSWORD_REQUIRED'));
		prompt.control.setValue('the-right-one');

		prompt.close();

		expect(prompt.isOpen).toBe(false);
		expect(prompt.control.value).toBe('');
		expect(prompt.proof).toEqual({});
	});

	it('offers no emailed code where the API does not say it takes one', () => {
		prompt.asksFor(refusal('CURRENT_PASSWORD_REQUIRED'));

		expect(prompt.canSwitch).toBe(false);
		prompt.switchWay();
		expect(prompt.usesEmailCode).toBe(false);
	});

	it('sends the code or the password, never both', () => {
		prompt.asksFor(refusalWithCode('CURRENT_PASSWORD_REQUIRED'));
		prompt.control.setValue('the-right-one');

		prompt.switchWay();
		expect(prompt.proof).toEqual({});
		prompt.emailCodeControl.setValue(' abcd2345 ');
		expect(prompt.proof).toEqual({ currentEmailCode: 'ABCD2345' });

		prompt.switchWay();
		expect(prompt.proof).toEqual({});
	});

	it('stays with the code after a save without one, and after a wrong one', () => {
		prompt.asksFor(refusalWithCode('CURRENT_PASSWORD_REQUIRED'));
		prompt.switchWay();

		prompt.asksFor(refusalWithCode('CURRENT_PASSWORD_REQUIRED'));
		expect(prompt.usesEmailCode).toBe(true);
		expect(prompt.isRefused).toBe(false);

		prompt.asksFor(refusalWithCode('CURRENT_EMAIL_CODE_INVALID'));
		expect(prompt.usesEmailCode).toBe(true);
		expect(prompt.isRefused).toBe(true);
		expect(prompt.emailCodeControl.invalid).toBe(true);
		expect(prompt.canSwitch).toBe(true);
	});

	it('asks an account without a password for the code only', () => {
		prompt.asksFor(refusalWithCode('CURRENT_EMAIL_CODE_REQUIRED'));

		expect(prompt.usesEmailCode).toBe(true);
		expect(prompt.canSwitch).toBe(false);
		prompt.asksFor(refusalWithCode('CURRENT_EMAIL_CODE_INVALID'));
		expect(prompt.canSwitch).toBe(false);
	});

	it('starts over once closed', () => {
		prompt.asksFor(refusalWithCode('CURRENT_EMAIL_CODE_REQUIRED'));

		prompt.close();
		prompt.asksFor(refusal('CURRENT_PASSWORD_REQUIRED'));

		expect(prompt.usesEmailCode).toBe(false);
	});
});

describe('CurrentPasswordFormFieldComponent', () => {
	let fixture: ComponentFixture<HostComponent>;
	let host: HostComponent;

	const element = (selector: string): HTMLElement => fixture.nativeElement.querySelector(selector);
	const input = () => element('input') as HTMLInputElement;
	const pressEnter = (target: HTMLElement) => {
		const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
		target.dispatchEvent(event);
		return event;
	};

	beforeEach(() => {
		fixture = TestBed.createComponent(HostComponent);
		host = fixture.componentInstance;
		// Focus only moves inside the document.
		document.body.appendChild(fixture.nativeElement);
		fixture.detectChanges();
	});

	afterEach(() => fixture.nativeElement.remove());

	const ask = (code: CurrentPasswordErrorCode) => {
		host.prompt.asksFor(refusal(code));
		fixture.detectChanges();
	};

	it('keeps the emailed code out of sight where the API does not take one', () => {
		ask(CurrentPasswordErrorCode.REQUIRED);

		expect(element('.current-password__switch')).toBeNull();
	});

	it('is not on screen until the API asks, then opens with the focus in it', () => {
		expect(input()).toBeNull();

		ask(CurrentPasswordErrorCode.REQUIRED);

		expect(document.activeElement).toBe(input());
		expect(input().type).toBe('password');
		expect(input().getAttribute('autocomplete')).toBe('current-password');
		expect(element('label').getAttribute('for')).toBe(input().id);
		expect(element('[role="alert"]').textContent).toContain('PROFILE_PAGE.CURRENT_PASSWORD.REQUIRED');
	});

	it('says a wrong password at the field, empties it and takes the focus back', () => {
		ask(CurrentPasswordErrorCode.REQUIRED);
		input().value = 'not-it';
		input().dispatchEvent(new Event('input'));
		expect(host.prompt.proof).toEqual({ currentPassword: 'not-it' });
		element('button[type="submit"]').focus();

		ask(CurrentPasswordErrorCode.INVALID);

		expect(input().value).toBe('');
		expect(document.activeElement).toBe(input());
		expect(element('[role="alert"]').textContent).toContain('PROFILE_PAGE.CURRENT_PASSWORD.INVALID');
	});

	it('confirms once on Enter, without the form’s own submit', () => {
		ask(CurrentPasswordErrorCode.REQUIRED);

		const event = pressEnter(input());

		expect(host.confirmations).toBe(1);
		expect(event.defaultPrevented).toBe(true);
		expect(host.submits).toBe(0);
	});

	it('CONTROL: Enter on the show password button does not save', () => {
		ask(CurrentPasswordErrorCode.REQUIRED);

		const event = pressEnter(element('ngx-password-form-field button'));

		expect(host.confirmations).toBe(0);
		expect(event.defaultPrevented).toBe(false);
	});
});

describe('the current password field beside a button', () => {
	const styles = readFileSync(join(__dirname, 'current-password.component.scss'), 'utf8');

	it('wraps its sentence in even lines, so no word is split and none is left alone', () => {
		const reason = /\.current-password__reason\s*\{([^}]*)\}/.exec(styles);

		expect(reason?.[1]).toMatch(/text-wrap:\s*balance;/);
	});

	it('keeps the eye button from lifting the input off the edge it shares with the button', () => {
		const eyeButton = /\.nb-form-field-addon\s*\{([^}]*)\}/.exec(styles);

		expect(eyeButton?.[1]).toMatch(/margin-block:\s*-1px;/);
	});
});

describe('the current password strings', () => {
	const folder = join(__dirname, '../../../../../../../i18n/assets/i18n');

	it.each(readdirSync(folder).filter((file) => file.endsWith('.json')))('%s has them all', (file) => {
		const strings = JSON.parse(readFileSync(join(folder, file), 'utf8'));
		const { LABEL, REQUIRED, INVALID } = strings.PROFILE_PAGE.CURRENT_PASSWORD;

		expect(LABEL).toBeTruthy();
		// Both name the link of the sign-in page as that page shows it.
		expect(REQUIRED).toContain('{{ forgotPassword }}');
		expect(INVALID).toContain('{{ forgotPassword }}');
		expect(strings.LOGIN_PAGE.FORGOT_PASSWORD_TITLE).toBeTruthy();
	});
});

describe('CurrentPasswordFormFieldComponent with the emailed code', () => {
	let fixture: ComponentFixture<HostComponent>;
	let host: HostComponent;
	const sendSigninCode = jest.fn();
	const getMe = jest.fn();

	const element = (selector: string): HTMLElement => fixture.nativeElement.querySelector(selector);
	const code = () => element('#current-email-code') as HTMLInputElement;
	const delivery = () => element('#current-email-code-delivery').textContent;
	const settle = async () => {
		await fixture.whenStable();
		fixture.detectChanges();
	};
	const send = async () => {
		(element('.email-code__row button') as HTMLButtonElement).click();
		await settle();
	};

	beforeEach(async () => {
		sendSigninCode.mockReset().mockReturnValue(of({}));
		getMe.mockReset().mockResolvedValue({ email: 'marie@example.com' });
		TestBed.configureTestingModule({
			providers: [
				{ provide: AuthService, useValue: { sendSigninCode } },
				{ provide: UsersService, useValue: { getMe } }
			]
		});
		fixture = TestBed.createComponent(HostComponent);
		host = fixture.componentInstance;
		document.body.appendChild(fixture.nativeElement);
		host.prompt.asksFor(refusalWithCode('CURRENT_PASSWORD_REQUIRED'));
		fixture.detectChanges();
	});

	afterEach(() => fixture.nativeElement.remove());

	const pickCode = async () => {
		element('.current-password__switch').click();
		await settle();
	};

	it('opens with the password, and changes to the code and back with the focus in the input', async () => {
		expect(code()).toBeNull();
		expect(element('[role="alert"]').textContent).toContain('PROFILE_PAGE.CURRENT_PASSWORD.REQUIRED_OR_CODE');

		await pickCode();
		expect(document.activeElement).toBe(code());
		expect(code().getAttribute('autocomplete')).toBe('one-time-code');
		expect(element('label').getAttribute('for')).toBe(code().id);

		await pickCode();
		expect(code()).toBeNull();
		expect(document.activeElement).toBe(element('#current-password'));
	});

	it('sends a code only when asked to, to the address the account has now', async () => {
		await pickCode();
		expect(sendSigninCode).not.toHaveBeenCalled();
		expect(delivery()).toContain('PROFILE_PAGE.CURRENT_PASSWORD.CODE_GOES_TO');

		await send();

		expect(sendSigninCode).toHaveBeenCalledTimes(1);
		expect(sendSigninCode).toHaveBeenCalledWith({ email: 'marie@example.com', codeOnly: true });
		expect(delivery()).toContain('PROFILE_PAGE.CURRENT_PASSWORD.CODE_SENT');
		expect(document.activeElement).toBe(code());
	});

	it('sends one code for two quick clicks, and keeps the button in reach of the keyboard', async () => {
		const answer = new Subject<object>();
		sendSigninCode.mockReturnValue(answer);
		await pickCode();
		const button = element('.email-code__row button') as HTMLButtonElement;

		button.click();
		await settle();
		button.click();
		await settle();

		expect(sendSigninCode).toHaveBeenCalledTimes(1);
		expect(button.disabled).toBe(false);
		answer.next({});
		await settle();
		expect(delivery()).toContain('PROFILE_PAGE.CURRENT_PASSWORD.CODE_SENT');
	});

	it('keeps the input last, where it lines up with the Save button', async () => {
		const field = element('ngx-current-password-form-field');
		expect(field.lastElementChild.tagName).toBe('NGX-PASSWORD-FORM-FIELD');

		await pickCode();
		expect(field.lastElementChild.lastElementChild.lastElementChild).toBe(element('.email-code__row'));
	});

	it.each([
		['too many codes', { status: 429 }, 'CODE_TOO_OFTEN'],
		['a failure', { status: 0 }, 'CODE_NOT_SENT']
	])('says it after %s, and lets the person try again', async (_case, error, key) => {
		sendSigninCode.mockReturnValue(throwError(() => error));
		await pickCode();

		await send();

		expect(delivery()).toContain(`PROFILE_PAGE.CURRENT_PASSWORD.${key}`);

		sendSigninCode.mockReturnValue(of({}));
		await send();
		expect(delivery()).toContain('PROFILE_PAGE.CURRENT_PASSWORD.CODE_SENT');
	});

	it('confirms on Enter in the code, not on Enter on the send button', async () => {
		await pickCode();
		const press = (target: HTMLElement) =>
			target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

		press(element('.email-code__row button'));
		expect(host.confirmations).toBe(0);
		press(code());
		expect(host.confirmations).toBe(1);
		expect(host.submits).toBe(0);
	});
});
