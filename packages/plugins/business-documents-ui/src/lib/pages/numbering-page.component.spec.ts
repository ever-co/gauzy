// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsGuard: class PermissionsGuard {}
}));

import { HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { BehaviorSubject } from 'rxjs';
import { ISequence, PermissionsEnum, SequenceResetPolicy } from '@gauzy/contracts';
import { Store, ToastrService } from '@gauzy/ui-core/core';
import { NumberingPageComponent } from './numbering-page.component';

const SEQUENCES = '/api/sequences';

const order: ISequence = {
	id: 'order',
	organizationId: 'org-1',
	key: 'ORDER',
	prefix: 'SO-',
	padding: 6,
	nextValue: 57,
	step: 1,
	resetPolicy: SequenceResetPolicy.NEVER,
	isActive: true
};
const invoice: ISequence = {
	id: 'invoice',
	organizationId: 'org-1',
	key: 'INVOICE',
	prefix: 'INV-',
	padding: 4,
	nextValue: 310,
	step: 10,
	resetPolicy: SequenceResetPolicy.YEARLY,
	lastResetAt: '2001-01-01T00:00:00.000Z' as unknown as Date,
	isActive: true
};
const shopOrder: ISequence = { ...order, id: 'shop-order', prefix: 'WEB-', channelId: 'shop', isActive: false };

/** The signed-in user, the organization and its features, as the app's store answers for them. */
class StoreStub {
	readonly permissions = new Set<PermissionsEnum>([PermissionsEnum.SEQUENCES_VIEW, PermissionsEnum.SEQUENCES_EDIT]);
	readonly features = new Set(['FEATURE_BUSINESS_DOCUMENTS']);
	readonly selectedOrganization$ = new BehaviorSubject<{ id: string } | null | undefined>({ id: 'org-1' });
	readonly featureOrganizations$ = new BehaviorSubject<unknown[]>([]);
	readonly featureTenant$ = new BehaviorSubject<unknown[]>([]);
	readonly featureToggles$ = new BehaviorSubject<unknown[]>([]);
	readonly userRolePermissions$ = new BehaviorSubject<unknown[]>([]);

	hasPermission = (permission: PermissionsEnum) => this.permissions.has(permission);
	hasFeatureEnabled = (feature: string) => this.features.has(feature);
}

/** Settings → Numbering, with the real dialogs and the API's answers. */
describe('NumberingPageComponent', () => {
	let store: StoreStub;
	let http: HttpTestingController;
	let fixture: ComponentFixture<NumberingPageComponent>;
	const toastr = { success: jest.fn() };

	/** Anywhere in the document, because a dialog is not a child of the page. */
	const find = <T extends HTMLElement>(test: string) => document.querySelector<T>(`[data-test="${test}"]`);
	const all = (test: string) =>
		[...document.querySelectorAll(`[data-test="${test}"]`)].map((one) => one.textContent?.trim());

	/** Renders the page and, unlike the fixture alone, an open dialog. */
	function render(): void {
		fixture.detectChanges();
		TestBed.tick();
	}

	function open(): void {
		fixture = TestBed.createComponent(NumberingPageComponent);
		document.body.appendChild(fixture.nativeElement);
		render();
	}

	function answerList(items: ISequence[]): void {
		http.expectOne({ method: 'GET', url: SEQUENCES }).flush({ items, total: items.length });
		render();
	}

	function openWith(...items: ISequence[]): void {
		open();
		answerList(items);
	}

	function press(test: string): void {
		find(test)!.click();
		render();
	}

	/** Opens the dialog of the series on screen, which reads the series again. */
	function openDialog(action: 'edit' | 'advance' | 'restart', stored: ISequence): void {
		press(action);
		http.expectOne({ method: 'GET', url: `${SEQUENCES}/${stored.id}` }).flush(stored);
		render();
	}

	function type(selector: string, value: string): void {
		const input = document.querySelector<HTMLInputElement>(selector)!;
		input.value = value;
		input.dispatchEvent(new Event('input'));
		render();
	}

	/** Presses Escape and lets it go again, where the focus is. */
	function escape(): void {
		for (const event of ['keydown', 'keyup']) {
			const target = document.activeElement ?? document.body;
			target.dispatchEvent(new KeyboardEvent(event, { key: 'Escape', keyCode: 27, bubbles: true }));
		}
		render();
	}

	beforeEach(() => {
		jest.clearAllMocks();
		store = new StoreStub();
		TestBed.configureTestingModule({
			imports: [NumberingPageComponent],
			providers: [
				{ provide: Store, useValue: store },
				{ provide: ToastrService, useValue: toastr }
			]
		});
		http = TestBed.inject(HttpTestingController);
		// Where `nb-layout` renders the dialogs in the app.
		TestBed.inject(NbOverlayContainerAdapter).setContainer(document.body);
	});

	afterEach(() => {
		http.verify();
		fixture.destroy();
		document.body.innerHTML = '';
	});

	describe('the list', () => {
		it('shows every series with its settings and the number its next document gets', () => {
			openWith(order);
			expect(all('next-number')).toEqual(['SO-000057']);
			expect(all('prefix')).toEqual(['SO-']);
			expect(all('digits')).toEqual(['6']);
			expect(all('next-value')).toEqual(['57']);
			expect(all('step')).toEqual(['1']);
			expect(all('restarts')).toEqual(['BUSINESS_DOCUMENTS.NUMBERING.RESET_POLICY.NEVER']);
		});

		it('shows 1 as the next value of a series that restarts with its next document', () => {
			openWith(invoice);
			expect(all('next-number')).toEqual(['INV-0001']);
			expect(all('next-value')).toEqual(['1']);
			expect(find('restart-due')).not.toBeNull();
		});

		it('is narrowed by the start of the key', () => {
			openWith(invoice, order);
			type('#numbering-key', 'ord');
			expect(all('next-number')).toEqual(['SO-000057']);
			type('#numbering-key', 'nothing');
			expect(find('series')).toBeNull();
			expect(find('no-match')).not.toBeNull();
		});

		it('tells the series of one sales channel apart, by name for a user who may see channels', () => {
			store.permissions.add(PermissionsEnum.CHANNELS_VIEW);
			openWith(order, shopOrder);
			expect(all('channel')).toEqual(['BUSINESS_DOCUMENTS.NUMBERING.CHANNEL_UNNAMED']);
			expect(all('inactive')).toHaveLength(1);

			http.expectOne('/api/channels?take=100').flush({ items: [{ id: 'shop', name: 'Web shop' }], total: 1 });
			render();
			expect(all('channel')).toEqual(['BUSINESS_DOCUMENTS.NUMBERING.CHANNEL']);
		});

		it('asks for no channel without that permission', () => {
			openWith(order, shopOrder);
			http.expectNone('/api/channels?take=100');
			expect(find('channel')).not.toBeNull();
		});

		it('says so when there is no series', () => {
			openWith();
			expect(find('empty')).not.toBeNull();
			expect(find('key-filter')).toBeNull();
		});

		it('offers to try again after a failure', () => {
			open();
			http.expectOne(SEQUENCES).flush(null, { status: 500, statusText: 'Failed' });
			render();
			press('retry');
			answerList([order]);
			expect(all('next-number')).toEqual(['SO-000057']);
		});

		it('says so when the API denies access', () => {
			open();
			http.expectOne(SEQUENCES).flush(null, { status: 403, statusText: 'Forbidden' });
			render();
			expect(find('forbidden')).not.toBeNull();
		});
	});

	describe('the feature', () => {
		it('asks the API for nothing and says so while it is off', () => {
			store.features.clear();
			open();
			http.expectNone(SEQUENCES);
			expect(find('off')).not.toBeNull();
			expect(find('series')).toBeNull();
		});

		it('follows the organization: its own switches arrive after it', () => {
			store.features.clear();
			open();
			store.features.add('FEATURE_BUSINESS_DOCUMENTS');
			store.featureOrganizations$.next([{}]);
			answerList([order]);
			expect(find('off')).toBeNull();
			expect(all('next-number')).toEqual(['SO-000057']);
		});

		it('drops an answer for the organization before', () => {
			open();
			const late = http.expectOne(SEQUENCES);
			store.selectedOrganization$.next({ id: 'org-2' });
			expect(late.cancelled).toBe(true);
			answerList([{ ...invoice, organizationId: 'org-2' }]);
			expect(all('next-number')).toEqual(['INV-0001']);
		});

		it('waits, and says nothing about the feature, until the app has chosen an organization', () => {
			store.features.clear();
			store.selectedOrganization$.next(undefined);
			open();
			expect(find('loading')).not.toBeNull();
		});

		it('says so when there is no organization to choose, and asks the API for nothing', () => {
			store.selectedOrganization$.next(null);
			open();
			http.expectNone(SEQUENCES);
			expect(find('no-organization')).not.toBeNull();
			expect(find('loading')).toBeNull();
		});

		it('says that it is off, organization or not', () => {
			store.features.clear();
			store.selectedOrganization$.next(null);
			open();
			expect(find('off')).not.toBeNull();
			expect(find('loading')).toBeNull();
		});

		it('takes the list away with the organization, and drops an answer still on its way', () => {
			openWith(order);
			openDialog('edit', order);
			press('cancel');
			const late = http.expectOne(SEQUENCES);
			store.selectedOrganization$.next(null);
			render();
			expect(late.cancelled).toBe(true);
			expect(find('series')).toBeNull();
			expect(find('no-organization')).not.toBeNull();

			store.selectedOrganization$.next({ id: 'org-1' });
			answerList([order]);
			expect(all('next-number')).toEqual(['SO-000057']);
		});

		it('lists only the series of the selected organization, whatever the access token reaches', () => {
			openWith(order, { ...order, id: 'other', organizationId: 'org-2', prefix: 'B-' });
			expect(all('next-number')).toEqual(['SO-000057']);
			expect(find('only-elsewhere')).toBeNull();
		});

		it('shows no series of another organization, and says how to get to its own', () => {
			openWith({ ...order, organizationId: 'org-2' });
			expect(find('series')).toBeNull();
			expect(find('empty')).toBeNull();
			expect(find('only-elsewhere')).not.toBeNull();
		});
	});

	describe('without SEQUENCES_EDIT', () => {
		it('shows the list and no action', () => {
			store.permissions.delete(PermissionsEnum.SEQUENCES_EDIT);
			openWith(order, invoice);
			expect(all('next-number')).toHaveLength(2);
			for (const action of ['actions-column', 'edit', 'advance', 'restart']) expect(find(action)).toBeNull();
		});

		it('takes the actions away when the permission is lost', () => {
			openWith(order);
			expect(find('edit')).not.toBeNull();
			store.permissions.delete(PermissionsEnum.SEQUENCES_EDIT);
			store.userRolePermissions$.next([]);
			render();
			expect(find('edit')).toBeNull();
		});
	});

	describe('the actions', () => {
		it('edit: shows the next number before saving, and states only the change', () => {
			openWith(order);
			openDialog('edit', order);
			expect(find('submit')).toHaveProperty('disabled', true);

			type('#series-prefix', 'SO-26-');
			type('#series-digits', '4');
			expect(find('number-now')?.textContent).toBe('SO-000057');
			expect(find('number-afterwards')?.textContent).toBe('SO-26-0057');
			http.expectNone({ method: 'PUT' });

			press('submit');
			const request = http.expectOne({ method: 'PUT', url: `${SEQUENCES}/order` });
			expect(request.request.body).toEqual({ prefix: 'SO-26-', padding: 4 });
			request.flush({ ...order, prefix: 'SO-26-', padding: 4 });
			render();

			expect(find('series-dialog')).toBeNull();
			expect(toastr.success).toHaveBeenCalledWith('BUSINESS_DOCUMENTS.NUMBERING.SAVED', { key: 'ORDER' });
			expect(all('next-number')).toEqual(['SO-26-0057']);
			// A document took a number while the dialog was open.
			answerList([{ ...order, prefix: 'SO-26-', padding: 4, nextValue: 58 }]);
			expect(all('next-number')).toEqual(['SO-26-0058']);
		});

		it('move forward: shows the refusal of the API as it words it, and the counter as it is now', () => {
			openWith(order);
			openDialog('advance', order);
			expect(find('number-afterwards')).toBeNull();
			type('#series-counter', '60');
			expect(find('number-afterwards')?.textContent).toBe('SO-000060');

			press('submit');
			const reason =
				"the series 'ORDER' already continues from 61; a counter only moves forward, so state a next value above it.";
			http.expectOne({ method: 'POST', url: `${SEQUENCES}/order/advance` }).flush(
				{ statusCode: 400, message: `PRECONDITION_REQUIRED: ${reason}` },
				{ status: 400, statusText: 'Bad Request' }
			);
			http.expectOne({ method: 'GET', url: `${SEQUENCES}/order` }).flush({ ...order, nextValue: 61 });
			render();
			expect(find('refusal')?.textContent).toBe(reason);
			expect(find('number-now')?.textContent).toBe('SO-000061');

			// What was typed stays, and a value ahead of the counter goes through.
			type('#series-counter', '70');
			press('submit');
			const request = http.expectOne({ method: 'POST', url: `${SEQUENCES}/order/advance` });
			expect(request.request.body).toEqual({ nextValue: 70 });
			expect(find('refusal')).toBeNull();
			request.flush({ ...order, nextValue: 70 });
			render();
			expect(all('next-number')).toEqual(['SO-000070']);
			answerList([{ ...order, nextValue: 70 }]);
		});

		it('restart: shows the first number of the new period, and why a guarded series is refused', () => {
			openWith(invoice);
			openDialog('restart', invoice);
			expect(find('number-now')?.textContent).toBe('INV-0310');
			expect(find('number-afterwards')?.textContent).toBe('INV-0001');
			expect(find('number-then')?.textContent).toBe('INV-0011');

			press('submit');
			http.expectOne({ method: 'POST', url: `${SEQUENCES}/invoice/reset` }).flush(
				{ message: 'PRECONDITION_REQUIRED: this series must stay without gaps.' },
				{ status: 400, statusText: 'Bad Request' }
			);
			http.expectOne(`${SEQUENCES}/invoice`).flush(null, { status: 500, statusText: 'Failed' });
			render();
			expect(find('refusal')?.textContent).toBe('this series must stay without gaps.');

			press('cancel');
			expect(find('series-dialog')).toBeNull();
			expect(toastr.success).not.toHaveBeenCalled();
			answerList([invoice]);
		});

		it('Escape closes the dialog, but not while it saves', () => {
			openWith(invoice);
			openDialog('restart', invoice);
			press('submit');
			const request = http.expectOne({ method: 'POST', url: `${SEQUENCES}/invoice/reset` });
			escape();
			expect(request.cancelled).toBe(false);
			expect(find('series-dialog')).not.toBeNull();

			request.flush({ message: 'not due' }, { status: 400, statusText: 'Bad Request' });
			http.expectOne(`${SEQUENCES}/invoice`).flush(invoice);
			escape();
			expect(find('series-dialog')).toBeNull();
			answerList([invoice]);
		});

		it('Escape closes the open list of restart settings first, and keeps what was typed', () => {
			openWith(order);
			openDialog('edit', order);
			type('#series-prefix', 'SO-26-');
			document.querySelector<HTMLElement>('#series-restarts button')!.click();
			render();
			expect(document.querySelector('nb-option-list')).not.toBeNull();

			escape();
			expect(document.querySelector('nb-option-list')).toBeNull();
			expect(document.querySelector<HTMLInputElement>('#series-prefix')?.value).toBe('SO-26-');

			escape();
			expect(find('series-dialog')).toBeNull();
			answerList([order]);
		});

		it('offers no restart for a series that never restarts', () => {
			openWith(order);
			expect(find('restart')).toHaveProperty('disabled', true);
		});

		it('keeps the list on screen when reading it again fails', () => {
			openWith(order);
			openDialog('edit', order);
			press('cancel');
			http.expectOne(SEQUENCES).flush(null, { status: 500, statusText: 'Failed' });
			render();
			expect(all('next-number')).toEqual(['SO-000057']);
		});
	});
});
