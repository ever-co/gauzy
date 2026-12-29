import { Injectable } from '@angular/core';
import { FormControl } from '@angular/forms';
import { Observable, Subject } from 'rxjs';
import { CurrentPasswordErrorCode, IAccountChangeProof } from '@gauzy/contracts';

/** The answers of the API that are about the emailed code, not about the password. */
const EMAIL_CODE_REASONS = [CurrentPasswordErrorCode.EMAIL_CODE_REQUIRED, CurrentPasswordErrorCode.EMAIL_CODE_INVALID];

/** The answers of the API after a wrong password or a wrong code. */
const REFUSED_REASONS = [CurrentPasswordErrorCode.INVALID, CurrentPasswordErrorCode.EMAIL_CODE_INVALID];

/**
 * Whether a form that changes one's own email or password must ask for a confirmation, and what was typed: the current
 * password, or the code sent to the current email address.
 *
 * The API decides, not the form: the field stays closed until a save is answered with one of the codes, so a server
 * that does not check the change never shows it, and one that knows no emailed code never offers it.
 */
@Injectable()
export class CurrentPasswordPrompt {
	readonly control = new FormControl('', { nonNullable: true });
	readonly emailCodeControl = new FormControl('', { nonNullable: true });

	private _reason: CurrentPasswordErrorCode | null = null;
	private _hasPassword = true;
	private _acceptsEmailCode = false;
	private _usesEmailCode = false;
	private readonly _asked$ = new Subject<void>();

	/** Emits each time the field asks: the first time, after a wrong answer, and when the person picks the other way. */
	readonly asked$: Observable<void> = this._asked$.asObservable();

	/** Whether the form shows the field. */
	get isOpen(): boolean {
		return this._reason !== null;
	}

	/** Whether the password or the code sent last was wrong. */
	get isRefused(): boolean {
		return REFUSED_REASONS.includes(this._reason);
	}

	/** Whether the person confirms with the emailed code instead of the password. */
	get usesEmailCode(): boolean {
		return this._usesEmailCode;
	}

	/** Whether the person can pick between the two: the API takes a code, and the account has a password. */
	get canSwitch(): boolean {
		return this._acceptsEmailCode && this._hasPassword;
	}

	/** What the save adds to its request: nothing while the field is empty, since the API rejects an empty one. */
	get proof(): IAccountChangeProof {
		if (this._usesEmailCode) {
			return this._emailCodeProof;
		}
		const currentPassword = this.control.value;
		return currentPassword ? { currentPassword } : {};
	}

	/**
	 * Opens the field when a failed save was refused for want of a right password or code.
	 *
	 * @param error - The error the save failed with.
	 * @returns `false` for any other error, which the form reports as it always did.
	 */
	asksFor(error: any): boolean {
		const code = error?.error?.code;
		if (!Object.values(CurrentPasswordErrorCode).includes(code)) {
			return false;
		}
		this._reason = code;
		this._readWaysOf(code, error.error.acceptsEmailCode === true);
		this._clear();
		if (this.isRefused) {
			// Marks the input until the person types again.
			this._activeControl.setErrors({ refused: true });
			this._activeControl.markAsTouched();
		}
		this._asked$.next();
		return true;
	}

	/** Changes from the password to the emailed code, or back. */
	switchWay(): void {
		if (!this.canSwitch) {
			return;
		}
		this._usesEmailCode = !this._usesEmailCode;
		this._reason = CurrentPasswordErrorCode.REQUIRED;
		this._clear();
		this._asked$.next();
	}

	/** Closes the field and forgets what was typed. */
	close(): void {
		this._reason = null;
		this._hasPassword = true;
		this._acceptsEmailCode = false;
		this._usesEmailCode = false;
		this._clear();
	}

	private get _emailCodeProof(): IAccountChangeProof {
		// Every code is in capitals, and a wrong try counts: one typed in small letters is still the right one.
		const currentEmailCode = this.emailCodeControl.value.trim().toUpperCase();
		if (!currentEmailCode) {
			return {};
		}
		return { currentEmailCode };
	}

	private get _activeControl(): FormControl<string> {
		if (this._usesEmailCode) {
			return this.emailCodeControl;
		}
		return this.control;
	}

	private _readWaysOf(code: CurrentPasswordErrorCode, acceptsEmailCode: boolean): void {
		const isAboutEmailCode = EMAIL_CODE_REASONS.includes(code);
		this._acceptsEmailCode = isAboutEmailCode || acceptsEmailCode;
		if (code === CurrentPasswordErrorCode.EMAIL_CODE_REQUIRED) {
			this._hasPassword = false;
		}
		// A save without a code is answered "password required": the person who picked the code stays with it.
		const staysWithEmailCode = this._usesEmailCode && this._acceptsEmailCode && !this.isRefused;
		this._usesEmailCode = isAboutEmailCode || staysWithEmailCode;
	}

	private _clear(): void {
		this.control.reset();
		this.emailCodeControl.reset();
	}
}
