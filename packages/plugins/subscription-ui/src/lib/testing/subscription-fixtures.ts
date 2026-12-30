import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpErrorResponse } from '@angular/common/http';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { ID, OperationStatus, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import {
	IChoice,
	IRunLine,
	IRunOperation,
	IRunPreview,
	IRunResult,
	ISubscription,
	ISubscriptionCycle,
	ISubscriptionPlan
} from '../models/subscription.model';
import { SubscriptionLookupService } from '../services/subscription-lookup.service';
import { SubscriptionsApiService } from '../services/subscriptions-api.service';

/** What the specs of the pages share: the API's answers, a person's permissions, and the app's English texts. */

const LOCALES = join(__dirname, '../../../../../ui-core/i18n/assets/i18n');

/** The app's own texts of one language, so a spec reads what a person reads. */
export function appTexts(language: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(LOCALES, `${language}.json`), 'utf8'));
}

export const ORGANIZATION_ID = 'organization-1';
export const TENANT_ID = 'tenant-1';

/** Everybody here may at least look; what they may change is what each spec is about. */
export const VIEW_PERMISSIONS = [
	PermissionsEnum.SUBSCRIPTIONS_VIEW,
	PermissionsEnum.ORG_CONTACT_VIEW,
	PermissionsEnum.ORG_INVENTORY_VIEW
];

/** The features of an organization that uses subscriptions and bills them. */
export const FEATURES = ['FEATURE_SUBSCRIPTION', 'FEATURE_SUBSCRIPTION_BILLING'];

export function storeWith(permissions: PermissionsEnum[], features: string[] = FEATURES) {
	const organization = { id: ORGANIZATION_ID, tenantId: TENANT_ID, currency: 'EUR' };
	const on = [...features];
	const store = {
		selectedOrganization: organization as typeof organization | null,
		selectedOrganization$: new BehaviorSubject<typeof organization | null>(organization),
		featureOrganizations$: new BehaviorSubject<unknown[]>([]),
		featureTenant$: new BehaviorSubject<unknown[]>([]),
		userRolePermissions$: new BehaviorSubject(permissions.map((permission) => ({ permission, enabled: true }))),
		hasPermission: (permission: PermissionsEnum) => permissions.includes(permission),
		hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
		hasFeatureEnabled: (feature: string) => on.includes(feature),
		/** The features of the organization change, as when another one is chosen in the header. */
		switchFeatures: (...next: string[]) => {
			on.splice(0, on.length, ...next);
			store.featureOrganizations$.next([]);
		}
	};
	return store;
}

/** Sets the date a spec lives on, and lets time itself run. Undo it with `jest.useRealTimers()`. */
export function onDay(now: string): void {
	jest.useFakeTimers({
		now: new Date(now),
		doNotFake: [
			'cancelAnimationFrame',
			'clearImmediate',
			'clearInterval',
			'clearTimeout',
			'nextTick',
			'performance',
			'queueMicrotask',
			'requestAnimationFrame',
			'setImmediate',
			'setInterval',
			'setTimeout'
		]
	});
}

/** The error the API answers with: its envelope, with a code or without. */
export function apiError(status: number, code?: string, message = 'The API said no.'): HttpErrorResponse {
	return new HttpErrorResponse({ status, error: { statusCode: status, message, ...(code ? { code } : {}) } });
}

/** The error of a request that got no answer. */
export function noAnswer(): HttpErrorResponse {
	return new HttpErrorResponse({ status: 0, error: new ProgressEvent('error') });
}

/** What the pages read from the rest of the platform. */
export function lookupMock() {
	return {
		customers: jest.fn((ids: ID[]) =>
			of(namesOf(ids, { 'customer-1': 'Ada Lovelace', 'customer-2': 'Grace Hopper' }))
		),
		findCustomers: jest.fn((_: string) => of<IChoice[]>([{ value: 'customer-1', label: 'Ada Lovelace' }])),
		mayReadCustomers: jest.fn(() => true),
		plans: jest.fn((ids: ID[]) =>
			of(
				new Map(
					[plan(), plan({ id: 'plan-2', name: 'Pro' })]
						.filter(({ id }) => ids.includes(id))
						.map((one) => [one.id, one])
				)
			)
		),
		variants: jest.fn((ids: ID[]) => of(namesOf(ids, { 'variant-1': 'Coffee beans (BEANS-1KG)' }))),
		target: jest.fn(() => of<string | null>('Coffee beans')),
		mayReadProducts: jest.fn(() => true),
		targets: jest.fn(() =>
			of<IChoice[]>([
				{ value: 'product:product-1', label: 'Coffee beans' },
				{ value: 'variant:variant-1', label: 'Coffee beans (BEANS-1KG)' }
			])
		),
		currencies: jest.fn(() =>
			of<IChoice[]>([
				{ value: 'EUR', label: 'EUR Euro' },
				{ value: 'JPY', label: 'JPY Yen' }
			])
		)
	};
}

function namesOf(ids: readonly ID[], names: Record<ID, string>): Map<ID, string> {
	return new Map(ids.filter((id) => names[id]).map((id) => [id, names[id]]));
}

export interface IPageSetup {
	api: object;
	lookup?: object;
	permissions?: PermissionsEnum[];
	store?: object;
	/** The record the page's address names. */
	id?: ID;
	/** Values of the component's inputs. */
	inputs?: Record<string, unknown>;
}

/** A page as it stands in the app: English texts, the person's permissions, and the API mocked. */
export function renderPage<T>(page: Type<T>, setup: IPageSetup) {
	const params = convertToParamMap(setup.id ? { id: setup.id } : {});
	TestBed.configureTestingModule({
		imports: [page],
		providers: [
			provideRouter([]),
			{ provide: SubscriptionsApiService, useValue: setup.api },
			{ provide: SubscriptionLookupService, useValue: setup.lookup ?? lookupMock() },
			{ provide: Store, useValue: setup.store ?? storeWith([...VIEW_PERMISSIONS, ...(setup.permissions ?? [])]) },
			{ provide: ActivatedRoute, useValue: { paramMap: of(params), snapshot: {} } }
		]
	});
	speak('en');
	provideOverlayHost();
	const fixture = TestBed.createComponent(page);
	for (const [name, value] of Object.entries(setup.inputs ?? {})) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	const el: HTMLElement = fixture.nativeElement;
	const find = (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`);
	const settle = () => fixture.detectChanges();
	return {
		fixture,
		el,
		find,
		settle,
		text: (test: string) => textOf(find(test)),
		click: (test: string) => {
			find(test)?.click();
			settle();
		},
		type: (test: string, value: string) => {
			typeInto(find(test), value);
			settle();
		},
		choose: (test: string, option: string) => {
			chooseIn(find(test), option);
			settle();
		},
		/** The rows of a table, each as the text a person reads. */
		rows: (table: string) => Array.from(find(table)?.querySelectorAll('tbody tr') ?? [], textOf),
		/** The buttons of the page's header, by their test names. */
		actions: () =>
			Array.from(el.querySelectorAll('[data-test^="action-"]'), (button) =>
				(button.getAttribute('data-test') ?? '').replace('action-', '')
			)
	};
}

/** Where the dialogs are drawn: in the app the `nb-layout` around every page. */
function provideOverlayHost(): void {
	document.querySelector('#overlay-host')?.remove();
	const host = document.createElement('div');
	host.id = 'overlay-host';
	document.body.appendChild(host);
	TestBed.inject(NbOverlayContainerAdapter).setContainer(host);
}

export function speak(language: string): void {
	const translate = TestBed.inject(TranslateService);
	translate.setTranslation(language, appTexts(language) as Parameters<TranslateService['setTranslation']>[1]);
	translate.use(language);
}

/** The text piece by piece, a space between each: `textContent` runs the cells of a table together. */
export function textOf(element: Element | null | undefined): string {
	if (!element) return '';
	const pieces: string[] = [];
	const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	while (texts.nextNode()) {
		const piece = (texts.currentNode.nodeValue ?? '').replace(/\s+/g, ' ').trim();
		if (piece) pieces.push(piece);
	}
	return pieces.join(' ');
}

/** The element itself where it is a field, or the field inside it. */
function fieldOf(element: HTMLElement | null): HTMLInputElement {
	const field = element?.matches('input, textarea') ? element : element?.querySelector('input, textarea');
	if (!field) throw new Error('There is no such field');
	return field as HTMLInputElement;
}

function typeInto(element: HTMLElement | null, value: string): void {
	const field = fieldOf(element);
	field.value = value;
	field.dispatchEvent(new Event('input'));
}

/** Chooses an option of a select, or of a field that offers matches, by its text. */
function chooseIn(element: HTMLElement | null, option: string): void {
	const select = element?.querySelector<HTMLElement>('button.select-button');
	if (select) select.click();
	else typeInto(element, option);
	TestBed.tick();
	const options = Array.from(document.querySelectorAll<HTMLElement>('nb-option'));
	const wanted = options.find((one) => textOf(one) === option);
	if (!wanted) throw new Error(`No option "${option}" among ${options.map(textOf).join(', ')}`);
	wanted.click();
	TestBed.tick();
}

/** The open dialog, which is drawn over the page and not inside it. */
export function openDialog(name = 'action-dialog') {
	const root = () => document.querySelector<HTMLElement>(`#overlay-host [data-test="${name}"]`);
	const find = (test: string) => root()?.querySelector<HTMLElement>(`[data-test="${test}"]`) ?? null;
	return {
		root,
		find,
		text: () => textOf(root()),
		type: (test: string, value: string) => {
			typeInto(find(test), value);
			TestBed.tick();
		},
		choose: (test: string, option: string) => chooseIn(find(test), option),
		/** Picks a radio button. */
		mark: (test: string) => {
			find(test)
				?.querySelector('input')
				?.dispatchEvent(new Event('change', { bubbles: true }));
			TestBed.tick();
		},
		click: (test: string) => {
			find(test)?.click();
			TestBed.tick();
		},
		/** Presses Escape, anywhere on the page. */
		escape: () => {
			document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', keyCode: 27 }));
			TestBed.tick();
		}
	};
}

// ------------------------------------------------------------------ the API's answers

export function plan(overrides: Partial<ISubscriptionPlan> = {}): ISubscriptionPlan {
	return {
		id: 'plan-1',
		name: 'Coffee club',
		code: 'COFFEE',
		description: null,
		productId: null,
		variantId: 'variant-1',
		billingPeriod: 'MONTHLY',
		billingInterval: 1,
		maxBillingCycles: null,
		trialDays: null,
		setupFee: null,
		discountPercentage: null,
		currency: 'EUR',
		isActive: true,
		...overrides
	};
}

export function cycle(overrides: Partial<ISubscriptionCycle> = {}): ISubscriptionCycle {
	return {
		id: 'cycle-1',
		periodStart: '2026-12-01T12:00:00.000Z',
		periodEnd: '2027-01-01T12:00:00.000Z',
		amount: '29.500000',
		currency: 'EUR',
		status: 'PENDING',
		dueAt: '2026-12-01T12:00:00.000Z',
		paidAt: null,
		attemptCount: 0,
		lastError: null,
		nextRetryAt: null,
		metadata: null,
		...overrides
	};
}

export function subscription(overrides: Partial<ISubscription> = {}): ISubscription {
	return {
		id: 'subscription-1',
		version: 7,
		planId: 'plan-1',
		customerId: 'customer-1',
		status: 'ACTIVE',
		quantity: '2.000000',
		currency: 'EUR',
		currentPeriodStart: '2026-12-01T12:00:00.000Z',
		currentPeriodEnd: '2027-01-01T12:00:00.000Z',
		nextBillingAt: '2027-01-01T12:00:00.000Z',
		billingCycleCount: 3,
		createdAt: '2026-10-01T12:00:00.000Z',
		metadata: null,
		items: [{ id: 'item-1', variantId: 'variant-1', quantity: '2.000000', unitPrice: '14.750000' }],
		billings: [],
		...overrides
	};
}

export function runLine(overrides: Partial<IRunLine> = {}): IRunLine {
	return {
		subscriptionId: 'subscription-1',
		customerId: 'customer-1',
		planId: 'plan-1',
		decision: 'BILL',
		amount: '29.500000',
		currency: 'EUR',
		periodStart: '2026-12-01T12:00:00.000Z',
		periodEnd: '2027-01-01T12:00:00.000Z',
		...overrides
	};
}

export function runPreview(overrides: Partial<IRunPreview> = {}): IRunPreview {
	const lines = overrides.lines ?? [runLine()];
	return {
		preview: true,
		asOf: '2026-12-28T09:00:00.000Z',
		examined: lines.length,
		totals: [{ currency: 'EUR', amount: '29.500000', cycles: 1 }],
		...overrides,
		lines
	};
}

/** A billing run as the operations of the platform keep it. */
export function billingRun(overrides: Partial<IRunOperation> = {}, output?: Partial<IRunResult>): IRunOperation {
	return {
		id: 'run-1',
		status: OperationStatus.COMPLETED,
		input: { asOf: '2026-12-28T09:00:00.000Z' },
		state: null,
		result: output
			? { steps: {}, output: { examined: 0, billed: 0, failed: 0, skipped: 0, held: 0, refused: 0, ...output } }
			: null,
		lastError: null,
		startedAt: '2026-12-28T09:00:05.000Z',
		finishedAt: null,
		createdAt: '2026-12-28T09:00:00.000Z',
		...overrides
	} as unknown as IRunOperation;
}

/** A page of a list. */
export function pageOf<T>(...items: T[]) {
	return { items, total: items.length };
}
