import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
import {
	AuthService,
	ErrorHandlingService,
	RoleService,
	Store,
	ToastrService,
	UsersService
} from '@gauzy/ui-core/core';
import { EditProfileFormComponent } from './edit-profile-form.component';
import { EditProfileFormModule } from './edit-profile-form.module';

const ANN = { id: 'user-1', email: 'ann@example.com', firstName: 'Ann', lastName: 'Brown', tags: [] };
const refusal = (code: string) => ({ status: 400, error: { statusCode: 400, message: 'Refused', code } });
const REQUIRED = refusal('CURRENT_PASSWORD_REQUIRED');
const INVALID = refusal('CURRENT_PASSWORD_INVALID');

/**
 * The profile page when the API asks for the current password before it changes the email or the password: the save it
 * refused is sent again with it, and nothing the person typed is lost. An API that does not ask never shows the field.
 */
describe('EditProfileFormComponent, asked for the current password', () => {
	let fixture: ComponentFixture<EditProfileFormComponent>;
	let component: EditProfileFormComponent;
	let update: jest.Mock;
	let handleError: jest.Mock;
	let success: jest.Mock;

	const field = (): HTMLInputElement => fixture.nativeElement.querySelector('footer input[type="password"]');
	const saveButton = (): HTMLButtonElement =>
		fixture.nativeElement.querySelector('footer > button[status="success"]');
	const settle = async () => {
		await fixture.whenStable();
		fixture.detectChanges();
	};
	const save = async () => {
		saveButton().click();
		await settle();
	};
	const typePassword = (value: string) => {
		field().value = value;
		field().dispatchEvent(new Event('input'));
	};

	beforeEach(async () => {
		update = jest.fn().mockResolvedValue({ ...ANN });
		handleError = jest.fn();
		success = jest.fn();
		const store = {
			user: { ...ANN },
			userId: ANN.id,
			user$: new BehaviorSubject(null),
			selectedOrganization$: of(null),
			preferredLanguage: 'en',
			preferredLanguage$: of('en'),
			userRolePermissions$: of([]),
			hasPermission: () => true,
			hasAnyPermission: () => true
		};
		TestBed.configureTestingModule({
			imports: [EditProfileFormModule],
			providers: [
				{ provide: Store, useValue: store },
				{ provide: AuthService, useValue: { hasRole: () => of(true) } },
				{ provide: UsersService, useValue: { update, getMe: async () => ({ ...ANN }) } },
				{ provide: ToastrService, useValue: { success, error: jest.fn(), danger: jest.fn() } },
				{ provide: ErrorHandlingService, useValue: { handleError } }
			]
		});
		TestBed.overrideProvider(RoleService, { useValue: { getAll: async () => ({ items: [], total: 0 }) } });
		fixture = TestBed.createComponent(EditProfileFormComponent);
		component = fixture.componentInstance;
		// Focus only moves inside the document.
		document.body.appendChild(fixture.nativeElement);
		component.form.patchValue({ ...ANN, email: 'ann.brown@example.com' });
		fixture.detectChanges();
		await settle();
	});

	afterEach(() => fixture.nativeElement.remove());

	it('CONTROL: shows no field and sends no password while the API does not ask', async () => {
		await save();

		expect(field()).toBeNull();
		expect(update).toHaveBeenCalledTimes(1);
		expect(update.mock.calls[0][1]).not.toHaveProperty('currentPassword');
		expect(success).toHaveBeenCalledWith('TOASTR.MESSAGE.PROFILE_UPDATED');
	});

	it('CONTROL: reports any other refusal as before, without the field', async () => {
		const taken = { status: 400, error: { message: 'Email is taken' } };
		update.mockRejectedValueOnce(taken);

		await save();

		expect(field()).toBeNull();
		expect(handleError).toHaveBeenCalledWith(taken);
	});

	it('opens the field beside Save with the focus in it, keeps what was typed and reports no error', async () => {
		component.form.patchValue({ password: 'new-one', repeatPassword: 'new-one' });
		update.mockRejectedValueOnce(REQUIRED);

		await save();

		expect(document.activeElement).toBe(field());
		expect(component.form.value).toMatchObject({
			email: 'ann.brown@example.com',
			password: 'new-one',
			repeatPassword: 'new-one'
		});
		expect(saveButton().disabled).toBe(false);
		expect(handleError).not.toHaveBeenCalled();
		expect(success).not.toHaveBeenCalled();
	});

	it('sends the same save again with it, then closes the field and forgets both passwords', async () => {
		component.form.patchValue({ password: 'new-one', repeatPassword: 'new-one' });
		update.mockRejectedValueOnce(REQUIRED);
		await save();
		typePassword('present-one');

		await save();

		const [[, refused], [, accepted]] = update.mock.calls;
		expect(accepted).toEqual({ ...refused, currentPassword: 'present-one' });
		expect(field()).toBeNull();
		expect(component.currentPassword.control.value).toBe('');
		// Otherwise the next save, of a phone number say, would change the password once more and be asked again.
		expect(component.form.value).toMatchObject({ password: null, repeatPassword: null });
	});

	it('says a wrong password at the field and asks again', async () => {
		update.mockRejectedValueOnce(REQUIRED).mockRejectedValueOnce(INVALID);
		await save();
		typePassword('not-it');

		await save();

		expect(fixture.nativeElement.querySelector('footer [role="alert"]').textContent).toContain(
			'PROFILE_PAGE.CURRENT_PASSWORD.INVALID'
		);
		expect(field().value).toBe('');
		expect(document.activeElement).toBe(field());
		expect(component.form.value.email).toBe('ann.brown@example.com');
		expect(handleError).not.toHaveBeenCalled();
	});

	it('after too many wrong passwords, says so and keeps the field and the form', async () => {
		const locked = { status: 429, error: { message: 'Too many failed attempts for this account.' } };
		update.mockRejectedValueOnce(REQUIRED).mockRejectedValueOnce(locked);
		await save();
		typePassword('not-it');

		await save();

		expect(handleError).toHaveBeenCalledWith(locked);
		expect(field()).not.toBeNull();
		expect(component.form.value.email).toBe('ann.brown@example.com');
	});
});
