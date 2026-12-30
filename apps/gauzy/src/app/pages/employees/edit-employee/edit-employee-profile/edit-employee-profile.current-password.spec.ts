import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import {
	NbButtonModule,
	NbCardModule,
	NbIconModule,
	NbInputModule,
	NbPopoverModule,
	NbSpinnerModule
} from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { EmployeeStore, ErrorHandlingService, ImageAssetService, Store, ToastrService } from '@gauzy/ui-core/core';
import {
	CurrentPasswordFormFieldModule,
	CurrentPasswordPrompt,
	LanguageSelectorModule,
	SharedModule
} from '@gauzy/ui-core/shared';
import { EditEmployeeMainComponent } from './edit-employee-main/edit-employee-main.component';
import { EditEmployeeProfileComponent } from './edit-employee-profile.component';

const ORGANIZATION = { id: 'org-1', tenantId: 'tenant-1' };
const ANN = {
	id: 'employee-1',
	profile_link: 'ann-brown',
	user: { id: 'user-1', email: 'ann@example.com', firstName: 'Ann', lastName: 'Brown', imageUrl: 'ann.png' }
};
const NEW_EMAIL = 'ann.brown@example.com';
const refusal = (code: string) => ({ status: 400, error: { statusCode: 400, message: 'Refused', code } });
const REQUIRED = refusal('CURRENT_PASSWORD_REQUIRED');
const INVALID = refusal('CURRENT_PASSWORD_INVALID');

/** A request the API refuses: rejected once awaited, as a real one is. */
const refuseWith = (error: unknown) => async () => {
	throw error;
};

/** Longer than the page waits before it reads the employee again after a save. */
const RELOAD_WAIT = 400;

/**
 * The employee page and its Account tab when the API asks for the current password before it changes one's own email.
 * The page sends the save and reads the employee again afterwards, the tab holds what was typed: the two are run
 * together, on the store they share.
 */
describe('EditEmployeeProfileComponent, asked for the current password', () => {
	let page: EditEmployeeProfileComponent;
	let fixture: ComponentFixture<EditEmployeeMainComponent>;
	let tab: EditEmployeeMainComponent;
	let employeeStore: EmployeeStore;
	let prompt: CurrentPasswordPrompt;
	let params$: BehaviorSubject<{ id: string }>;
	let updateUser: jest.Mock;
	let getEmployee: jest.Mock;
	let handleError: jest.Mock;
	let success: jest.Mock;

	const field = (): HTMLInputElement => fixture.nativeElement.querySelector('footer input[type="password"]');
	const settle = async (wait = 0) => {
		await new Promise((resolve) => setTimeout(resolve, wait));
		fixture.detectChanges();
	};
	const save = async (wait = 0) => {
		fixture.nativeElement.querySelector('footer > button').click();
		await settle(wait);
	};
	const typePassword = (value: string) => {
		field().value = value;
		field().dispatchEvent(new Event('input'));
	};

	beforeEach(async () => {
		updateUser = jest.fn().mockResolvedValue({ ...ANN.user });
		getEmployee = jest.fn(() => of({ ...ANN, user: { ...ANN.user } }));
		handleError = jest.fn();
		success = jest.fn();
		params$ = new BehaviorSubject({ id: ANN.id });
		employeeStore = new EmployeeStore({} as any, { select: () => of(null) } as any);
		prompt = new CurrentPasswordPrompt();
		const store = {
			selectedOrganization$: of(ORGANIZATION),
			preferredLanguage$: of('en'),
			hasPermission: () => true,
			hasFeatureEnabled: () => false
		};
		const toastr = { success, danger: jest.fn(), error: jest.fn() };

		TestBed.configureTestingModule({
			declarations: [EditEmployeeMainComponent],
			imports: [
				ReactiveFormsModule,
				NbButtonModule,
				NbCardModule,
				NbIconModule,
				NbInputModule,
				NbPopoverModule,
				NbSpinnerModule,
				TranslatePipe,
				SharedModule,
				LanguageSelectorModule,
				CurrentPasswordFormFieldModule
			],
			providers: [
				{ provide: Store, useValue: store },
				{ provide: EmployeeStore, useValue: employeeStore },
				{ provide: CurrentPasswordPrompt, useValue: prompt },
				{ provide: ErrorHandlingService, useValue: { handleError } },
				{ provide: ToastrService, useValue: toastr }
			]
		});
		TestBed.overrideProvider(ImageAssetService, { useValue: {} });

		page = new EditEmployeeProfileComponent(
			TestBed.inject(TranslateService),
			{ snapshot: { data: {} }, params: params$ } as any,
			{ getEmployeeById: getEmployee, update: jest.fn(async () => ({})) } as any,
			{ update: updateUser } as any,
			toastr as any,
			employeeStore,
			{ handleError } as any,
			store as any,
			{ registerPageTab: jest.fn() } as any,
			prompt
		);
		page.ngOnInit();

		fixture = TestBed.createComponent(EditEmployeeMainComponent);
		tab = fixture.componentInstance;
		// Focus only moves inside the document.
		document.body.appendChild(fixture.nativeElement);
		fixture.detectChanges();
		await settle(RELOAD_WAIT);
		getEmployee.mockClear();
		tab.form.patchValue({ email: NEW_EMAIL });
	});

	afterEach(() => {
		page.ngOnDestroy();
		fixture.nativeElement.remove();
	});

	it('CONTROL: shows no field and sends no password while the API does not ask', async () => {
		await save(RELOAD_WAIT);

		expect(field()).toBeNull();
		expect(updateUser).toHaveBeenCalledTimes(1);
		expect(updateUser.mock.calls[0][1]).not.toHaveProperty('currentPassword');
		expect(success).toHaveBeenCalledTimes(2);
		expect(getEmployee).toHaveBeenCalledTimes(1);
	});

	it('CONTROL: reports any other refusal as before and shows the stored values again', async () => {
		const taken = { status: 400, error: { message: 'Email is taken' } };
		updateUser.mockImplementationOnce(refuseWith(taken));

		await save(RELOAD_WAIT);

		expect(field()).toBeNull();
		expect(handleError).toHaveBeenCalledWith(taken);
		expect(tab.form.value.email).toBe(ANN.user.email);
	});

	it('opens the field with the focus in it, and the reload after the save leaves what was typed', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));

		await save(RELOAD_WAIT);

		expect(document.activeElement).toBe(field());
		expect(getEmployee).toHaveBeenCalledTimes(1);
		expect(tab.form.value.email).toBe(NEW_EMAIL);
		expect(handleError).not.toHaveBeenCalled();
		// The employee part went through, but the save as a whole did not: it must not read as done.
		expect(success).not.toHaveBeenCalled();
	});

	it('keeps what was typed when the API takes its time to ask', async () => {
		updateUser.mockImplementationOnce(
			() => new Promise((_resolve, reject) => setTimeout(() => reject(REQUIRED), RELOAD_WAIT * 2))
		);

		await save(RELOAD_WAIT * 3 + 100);

		expect(field()).not.toBeNull();
		expect(tab.form.value.email).toBe(NEW_EMAIL);
	});

	it('sends the same save again with the password, then closes the field and reads the employee', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));
		await save();
		typePassword('present-one');
		getEmployee.mockReturnValue(of({ ...ANN, user: { ...ANN.user, email: NEW_EMAIL, lastName: 'Stored' } }));

		await save(RELOAD_WAIT);

		const [[, refused], [, accepted]] = updateUser.mock.calls;
		expect(refused).not.toHaveProperty('currentPassword');
		expect(accepted).toEqual({ ...refused, currentPassword: 'present-one' });
		expect(field()).toBeNull();
		expect(prompt.control.value).toBe('');
		expect(employeeStore.userForm).not.toHaveProperty('currentPassword');
		expect(tab.form.value.lastName).toBe('Stored');
	});

	it('says a wrong password at the field and asks again', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED)).mockImplementationOnce(refuseWith(INVALID));
		await save();
		typePassword('not-it');

		await save(RELOAD_WAIT);

		expect(fixture.nativeElement.querySelector('footer [role="alert"]').textContent).toContain(
			'PROFILE_PAGE.CURRENT_PASSWORD.INVALID'
		);
		expect(field().value).toBe('');
		expect(tab.form.value.email).toBe(NEW_EMAIL);
	});

	it('saves a photo picked meanwhile without the refused email, and still asks for the email', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));
		await save();

		typePassword('not-it');
		await tab.updateImageAsset({ id: 'image-2', fullUrl: 'new.png' } as any);
		await settle(RELOAD_WAIT);

		expect(updateUser.mock.calls[1][1]).toMatchObject({ imageId: 'image-2' });
		expect(updateUser.mock.calls[1][1]).not.toHaveProperty('email');
		expect(updateUser.mock.calls[1][1]).not.toHaveProperty('currentPassword');
		expect(field()).not.toBeNull();
		expect(tab.form.value.email).toBe(NEW_EMAIL);
	});

	it('shows another employee as stored, without the field', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));
		await save();
		typePassword('present-one');
		getEmployee.mockReturnValue(of({ id: 'employee-2', user: { id: 'user-2', email: 'bob@example.com' } }));

		params$.next({ id: 'employee-2' });
		await settle(RELOAD_WAIT);

		expect(field()).toBeNull();
		expect(prompt.control.value).toBe('');
		expect(tab.form.value.email).toBe('bob@example.com');
	});

	it('does not ask on the form of another employee opened before the API answered', async () => {
		let refuse: (error: unknown) => void;
		updateUser.mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)));
		await save();
		getEmployee.mockReturnValue(of({ id: 'employee-2', user: { id: 'user-2', email: 'bob@example.com' } }));
		params$.next({ id: 'employee-2' });

		refuse(REQUIRED);
		await settle(RELOAD_WAIT);

		expect(field()).toBeNull();
		expect(tab.form.value.email).toBe('bob@example.com');
		expect(handleError).toHaveBeenCalledWith(REQUIRED);
	});

	it('forgets the password when the tab is left', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));
		await save();
		typePassword('present-one');

		fixture.destroy();

		expect(prompt.isOpen).toBe(false);
		expect(prompt.control.value).toBe('');
	});
});
