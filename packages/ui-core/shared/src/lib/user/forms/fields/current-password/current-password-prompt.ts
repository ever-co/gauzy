import { Injectable } from '@angular/core';
import { FormControl } from '@angular/forms';
import { Observable, Subject } from 'rxjs';
import { CurrentPasswordErrorCode, IUserUpdateInput } from '@gauzy/contracts';

/**
 * Whether a form that changes one's own email or password must ask for the current password, and what was typed.
 *
 * The API decides, not the form: the field stays closed until a save is answered with one of the two codes, so a
 * server that does not check the current password never shows it.
 */
@Injectable()
export class CurrentPasswordPrompt {
	readonly control = new FormControl('', { nonNullable: true });

	private _reason: CurrentPasswordErrorCode | null = null;
	private readonly _asked$ = new Subject<void>();

	/** Emits each time the API asks, the first time and after a wrong password. */
	readonly asked$: Observable<void> = this._asked$.asObservable();

	/** Whether the form shows the field. */
	get isOpen(): boolean {
		return this._reason !== null;
	}

	/** Whether the password sent last was wrong. */
	get isRefused(): boolean {
		return this._reason === CurrentPasswordErrorCode.INVALID;
	}

	/** What the save adds to its request: nothing while the field is empty, since the API rejects an empty password. */
	get proof(): Pick<IUserUpdateInput, 'currentPassword'> {
		const currentPassword = this.control.value;
		return currentPassword ? { currentPassword } : {};
	}

	/**
	 * Opens the field when a failed save was refused for the current password.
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
		this.control.reset();
		if (this.isRefused) {
			// Marks the input until the person types again.
			this.control.setErrors({ refused: true });
			this.control.markAsTouched();
		}
		this._asked$.next();
		return true;
	}

	/** Closes the field and forgets what was typed. */
	close(): void {
		this._reason = null;
		this.control.reset();
	}
}
