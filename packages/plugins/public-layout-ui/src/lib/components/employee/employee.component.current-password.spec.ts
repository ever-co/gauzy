import { Component, forwardRef, NgZone, NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ControlValueAccessor, FormsModule, NG_VALUE_ACCESSOR, ReactiveFormsModule } from '@angular/forms';
import {
	NbButtonModule,
	NbCardModule,
	NbDatepickerModule,
	NbDialogService,
	NbIconModule,
	NbInputModule,
	NbOverlayContainerAdapter,
	NbSelectModule,
	NbToggleModule,
	NbTooltipModule
} from '@nebular/theme';
import { NgSelectModule } from '@ng-select/ng-select';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom, of } from 'rxjs';
import {
	EmployeeAwardService,
	EmployeeLevelService,
	ErrorHandlingService,
	OrganizationEmploymentTypesService,
	Store,
	ToastrService
} from '@gauzy/ui-core/core';
import { CurrentPasswordFormFieldModule, SharedModule } from '@gauzy/ui-core/shared';
import { PublicPageEmployeeMutationComponent } from '../mutation/public-page-employee-mutation/public-page-employee-mutation.component';
import { EmployeeComponent } from './employee.component';

/** Stand-in for the shared widgets on the dialog's tabs: they only have to be form controls. */
@Component({
	selector: 'ga-rich-text-editor, ngx-language-selector, ga-currency',
	template: '',
	providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => FormControlStubComponent), multi: true }]
})
class FormControlStubComponent implements ControlValueAccessor {
	writeValue(): void {
		/* nothing to render */
	}
	registerOnChange(): void {
		/* never changes */
	}
	registerOnTouched(): void {
		/* never touched */
	}
}

const ANN = { id: 'employee-1', user: { id: 'user-1', email: 'ann@example.com', firstName: 'Ann' } } as any;
const NEW_EMAIL = 'ann.brown@example.com';
const refusal = (code: string) => ({ status: 400, error: { statusCode: 400, message: 'Refused', code } });
const REQUIRED = refusal('CURRENT_PASSWORD_REQUIRED');
const INVALID = refusal('CURRENT_PASSWORD_INVALID');

/**
 * The public page's edit dialog when the API asks for the current password before it changes one's own email. The
 * dialog used to close before the save was sent, which lost what the person typed.
 */
describe('EmployeeComponent, asked for the current password by the edit dialog', () => {
	let page: EmployeeComponent;
	let updateUser: jest.Mock;
	let updateEmployee: jest.Mock;
	let handleError: jest.Mock;
	let success: jest.Mock;
	let store: { userId: string } & Record<string, unknown>;

	const inDialog = <T extends HTMLElement>(selector: string): T => document.body.querySelector(selector) as T;
	const isOpen = () => !!inDialog('.dialog-footer');
	const field = () => inDialog<HTMLInputElement>('.dialog-footer input[type="password"]');
	const settle = async () => {
		await new Promise((resolve) => setTimeout(resolve));
		TestBed.inject(NgZone).run(() => TestBed.tick());
	};
	const type = (input: HTMLInputElement, value: string) => {
		input.value = value;
		input.dispatchEvent(new Event('input'));
	};
	const save = async () => {
		inDialog('.dialog-footer > button[status="primary"]').click();
		await settle();
	};
	const openAndType = async (email: string) => {
		page.openEditEmployeeDialog(ANN);
		await settle();
		type(inDialog<HTMLInputElement>('#emailInput'), email);
	};

	// jsdom has no `innerText`, which the password field binds its label to.
	beforeAll(() => {
		Object.defineProperty(HTMLElement.prototype, 'innerText', {
			configurable: true,
			set(this: HTMLElement, text: string) {
				this.textContent = text;
			}
		});
	});

	afterAll(() => {
		delete (HTMLElement.prototype as any).innerText;
	});

	beforeEach(() => {
		updateUser = jest.fn().mockResolvedValue({ ...ANN.user, email: NEW_EMAIL });
		updateEmployee = jest.fn().mockResolvedValue({});
		handleError = jest.fn();
		success = jest.fn();
		store = {
			userId: 'user-1',
			user: { id: 'user-1', tenantId: 'tenant-1' },
			selectedOrganization$: of(null),
			hasPermission: () => true
		};
		const toastr = { success, danger: jest.fn(), error: jest.fn() };
		TestBed.configureTestingModule({
			declarations: [PublicPageEmployeeMutationComponent],
			imports: [
				FormsModule,
				ReactiveFormsModule,
				NbButtonModule,
				NbCardModule,
				NbDatepickerModule,
				NbIconModule,
				NbInputModule,
				NbSelectModule,
				NbToggleModule,
				NbTooltipModule,
				NgSelectModule,
				SharedModule,
				CurrentPasswordFormFieldModule,
				FormControlStubComponent
			],
			providers: [
				{ provide: Store, useValue: store },
				{ provide: ToastrService, useValue: toastr },
				{ provide: ErrorHandlingService, useValue: { handleError } },
				{ provide: OrganizationEmploymentTypesService, useValue: {} },
				{ provide: EmployeeLevelService, useValue: {} },
				{ provide: EmployeeAwardService, useValue: {} }
			],
			schemas: [NO_ERRORS_SCHEMA]
		});
		// The app's <nb-layout> hosts Nebular's overlays; without one here, the body does.
		TestBed.inject(NbOverlayContainerAdapter).setContainer(document.body);
		page = new EmployeeComponent(
			TestBed.inject(TranslateService),
			{ update: updateEmployee } as any,
			{ update: updateUser } as any,
			{} as any,
			TestBed.inject(NbDialogService),
			toastr as any,
			store as any,
			{ handleError } as any
		);
		page.organization = { id: 'org-1', tenantId: 'tenant-1' } as any;
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		page.ngOnDestroy();
		TestBed.inject(NbOverlayContainerAdapter).clearContainer();
		document.body.querySelectorAll('.cdk-overlay-container').forEach((container) => container.remove());
		jest.restoreAllMocks();
	});

	it('CONTROL: closes and saves once, without a password, while the API does not ask', async () => {
		await openAndType(NEW_EMAIL);

		await save();

		expect(isOpen()).toBe(false);
		expect(updateUser).toHaveBeenCalledTimes(1);
		expect(updateUser.mock.calls[0][1]).not.toHaveProperty('currentPassword');
		expect(updateEmployee).toHaveBeenCalledTimes(1);
		expect(success).toHaveBeenCalledWith('PUBLIC_PAGE.EMPLOYEE_UPDATED');
	});

	it.each([
		['someone else’s page', 'admin-1', NEW_EMAIL],
		['one’s own page with the same email', 'user-1', ANN.user.email]
	])('CONTROL: closes before the save is answered for %s', async (_case, userId, email) => {
		store.userId = userId;
		updateUser.mockReturnValue(new Promise(() => undefined));
		await openAndType(email);

		await save();

		expect(updateUser).toHaveBeenCalledTimes(1);
		expect(isOpen()).toBe(false);
	});

	it('CONTROL: closes and reports any other refusal as before', async () => {
		const taken = { status: 400, error: { message: 'Email is taken' } };
		updateUser.mockRejectedValueOnce(taken);
		await openAndType(NEW_EMAIL);

		await save();

		expect(isOpen()).toBe(false);
		expect(handleError).toHaveBeenCalledWith(taken);
	});

	it('stays open with what was typed and puts the focus in the field', async () => {
		updateUser.mockRejectedValueOnce(REQUIRED);
		await openAndType(NEW_EMAIL);

		await save();

		expect(document.activeElement).toBe(field());
		expect(inDialog<HTMLInputElement>('#emailInput').value).toBe(NEW_EMAIL);
		expect(updateEmployee).not.toHaveBeenCalled();
		expect(handleError).not.toHaveBeenCalled();
	});

	it('sends the same save again with the password, then closes', async () => {
		updateUser.mockRejectedValueOnce(REQUIRED);
		await openAndType(NEW_EMAIL);
		await save();
		type(field(), 'present-one');

		await save();

		const [[, refused], [, accepted]] = updateUser.mock.calls;
		expect(accepted).toEqual({ ...refused, currentPassword: 'present-one' });
		expect(updateEmployee.mock.calls[0][1]).not.toHaveProperty('currentPassword');
		expect(isOpen()).toBe(false);
		expect((await firstValueFrom(page.employee$)).user.email).toBe(NEW_EMAIL);
	});

	it('says a wrong password at the field and asks again', async () => {
		updateUser.mockRejectedValueOnce(REQUIRED).mockRejectedValueOnce(INVALID);
		await openAndType(NEW_EMAIL);
		await save();
		type(field(), 'not-it');

		await save();

		expect(inDialog('.dialog-footer [role="alert"]').textContent).toContain(
			'PROFILE_PAGE.CURRENT_PASSWORD.INVALID'
		);
		expect(field().value).toBe('');
		expect(inDialog<HTMLInputElement>('#emailInput').value).toBe(NEW_EMAIL);
	});

	it('sends one save when Update is clicked twice', async () => {
		await openAndType(NEW_EMAIL);

		inDialog('.dialog-footer > button[status="primary"]').click();
		await save();

		expect(updateUser).toHaveBeenCalledTimes(1);
	});
});
