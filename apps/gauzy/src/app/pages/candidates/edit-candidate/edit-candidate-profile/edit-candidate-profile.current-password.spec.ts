import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { NbButtonModule, NbInputModule } from '@nebular/theme';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { CandidateStore, Store, ToastrService } from '@gauzy/ui-core/core';
import { CurrentPasswordFormFieldModule, CurrentPasswordPrompt, ImageUploaderModule } from '@gauzy/ui-core/shared';
import { EditCandidateMainComponent } from './edit-candidate-main/edit-candidate-main.component';
import { EditCandidateProfileComponent } from './edit-candidate-profile.component';

const ORGANIZATION = { id: 'org-1', tenantId: 'tenant-1' };
const ANN = { id: 'candidate-1', user: { id: 'user-1', email: 'ann@example.com', firstName: 'Ann' } };
const NEW_EMAIL = 'ann.brown@example.com';
const refusal = (code: string) => ({ status: 400, error: { statusCode: 400, message: 'Refused', code } });
const REQUIRED = refusal('CURRENT_PASSWORD_REQUIRED');
const INVALID = refusal('CURRENT_PASSWORD_INVALID');

/** A request the API refuses: rejected once awaited, as a real one is. */
const refuseWith = (error: unknown) => async () => {
	throw error;
};

/**
 * The candidate page and its Account tab when the API asks for the current password before it changes one's own email:
 * the page sends the save, the tab holds what was typed, on the store they share.
 */
describe('EditCandidateProfileComponent, asked for the current password', () => {
	let page: EditCandidateProfileComponent;
	let fixture: ComponentFixture<EditCandidateMainComponent>;
	let tab: EditCandidateMainComponent;
	let candidateStore: CandidateStore;
	let prompt: CurrentPasswordPrompt;
	let params$: BehaviorSubject<{ id: string }>;
	let updateUser: jest.Mock;
	let getCandidate: jest.Mock;
	let handleError: jest.Mock;
	let success: jest.Mock;

	const field = (): HTMLInputElement => fixture.nativeElement.querySelector('.actions input[type="password"]');
	const settle = async () => {
		await new Promise((resolve) => setTimeout(resolve));
		fixture.detectChanges();
	};
	const save = async () => {
		fixture.nativeElement.querySelector('.actions > button').click();
		await settle();
	};
	const typePassword = (value: string) => {
		field().value = value;
		field().dispatchEvent(new Event('input'));
	};

	beforeEach(async () => {
		updateUser = jest.fn().mockResolvedValue({ ...ANN.user });
		getCandidate = jest.fn(async () => ({ ...ANN, user: { ...ANN.user } }));
		handleError = jest.fn();
		success = jest.fn();
		params$ = new BehaviorSubject({ id: ANN.id });
		candidateStore = new CandidateStore();
		prompt = new CurrentPasswordPrompt();
		const store = {
			user: { id: 'user-1', tenantId: 'tenant-1' },
			user$: of(null),
			selectedOrganization: ORGANIZATION,
			selectedOrganization$: of(ORGANIZATION),
			hasPermission: () => true
		};
		const toastr = { success, danger: jest.fn(), error: jest.fn() };

		TestBed.configureTestingModule({
			declarations: [EditCandidateMainComponent],
			imports: [
				ReactiveFormsModule,
				NbButtonModule,
				NbInputModule,
				TranslatePipe,
				ImageUploaderModule,
				CurrentPasswordFormFieldModule
			],
			providers: [
				{ provide: Store, useValue: store },
				{ provide: CandidateStore, useValue: candidateStore },
				{ provide: CurrentPasswordPrompt, useValue: prompt },
				{ provide: ToastrService, useValue: toastr }
			]
		});

		page = new EditCandidateProfileComponent(
			{ params: params$ } as any,
			{} as any,
			{ getCandidateById: getCandidate } as any,
			candidateStore,
			{ update: updateUser } as any,
			toastr as any,
			{ handleError } as any,
			{} as any,
			{ getAll: () => of({ items: [] }) } as any,
			TestBed.inject(TranslateService),
			store as any,
			prompt
		);
		page.ngOnInit();

		fixture = TestBed.createComponent(EditCandidateMainComponent);
		tab = fixture.componentInstance;
		// Focus only moves inside the document.
		document.body.appendChild(fixture.nativeElement);
		fixture.detectChanges();
		await settle();
		getCandidate.mockClear();
		tab.form.patchValue({ email: NEW_EMAIL });
		fixture.detectChanges();
	});

	afterEach(() => {
		page.ngOnDestroy();
		fixture.nativeElement.remove();
	});

	it('CONTROL: shows no field and sends no password while the API does not ask', async () => {
		await save();

		expect(field()).toBeNull();
		expect(updateUser).toHaveBeenCalledTimes(1);
		expect(updateUser.mock.calls[0][1]).not.toHaveProperty('currentPassword');
		expect(success).toHaveBeenCalledTimes(1);
		expect(getCandidate).toHaveBeenCalledTimes(1);
	});

	it('CONTROL: reports any other refusal as before, without the field', async () => {
		const taken = { status: 400, error: { message: 'Email is taken' } };
		updateUser.mockImplementationOnce(refuseWith(taken));

		await save();

		expect(field()).toBeNull();
		expect(handleError).toHaveBeenCalledWith(taken);
	});

	it('opens the field with the focus in it and keeps what was typed', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));

		await save();

		expect(document.activeElement).toBe(field());
		expect(tab.form.value.email).toBe(NEW_EMAIL);
		expect(handleError).not.toHaveBeenCalled();
		expect(success).not.toHaveBeenCalled();
	});

	it('sends the same save again with the password, once, when Enter is pressed in the field', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));
		await save();
		typePassword('present-one');

		field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		await settle();

		expect(updateUser).toHaveBeenCalledTimes(2);
		const [[, refused], [, accepted]] = updateUser.mock.calls;
		expect(accepted).toEqual({ ...refused, currentPassword: 'present-one' });
		expect(field()).toBeNull();
		expect(prompt.control.value).toBe('');
		expect(candidateStore.userForm).not.toHaveProperty('currentPassword');
	});

	it('says a wrong password at the field and asks again', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED)).mockImplementationOnce(refuseWith(INVALID));
		await save();
		typePassword('not-it');

		await save();

		expect(fixture.nativeElement.querySelector('.actions [role="alert"]').textContent).toContain(
			'PROFILE_PAGE.CURRENT_PASSWORD.INVALID'
		);
		expect(field().value).toBe('');
		expect(tab.form.value.email).toBe(NEW_EMAIL);
	});

	it('saves a photo picked meanwhile without the refused email, and still asks for the email', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));
		await save();

		typePassword('not-it');
		await tab.updateImageAsset({ id: 'image-2' } as any);
		await settle();

		expect(updateUser.mock.calls[1][1]).toEqual({ imageId: 'image-2' });
		expect(getCandidate).toHaveBeenCalled();
		expect(field()).not.toBeNull();
		expect(tab.form.value.email).toBe(NEW_EMAIL);
	});

	it('shows another candidate as stored, without the field', async () => {
		updateUser.mockImplementationOnce(refuseWith(REQUIRED));
		await save();
		getCandidate.mockResolvedValue({ id: 'candidate-2', user: { id: 'user-2', email: 'bob@example.com' } });

		params$.next({ id: 'candidate-2' });
		await settle();

		expect(field()).toBeNull();
		expect(tab.form.value.email).toBe('bob@example.com');
	});

	it('does not ask on the form of another candidate opened before the API answered', async () => {
		let refuse: (error: unknown) => void;
		updateUser.mockReturnValueOnce(new Promise((_resolve, reject) => (refuse = reject)));
		await save();
		getCandidate.mockResolvedValue({ id: 'candidate-2', user: { id: 'user-2', email: 'bob@example.com' } });
		params$.next({ id: 'candidate-2' });

		refuse(REQUIRED);
		await settle();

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
