import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpErrorResponse } from '@angular/common/http';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import {
	IOrderBrief,
	IOrderClaim,
	IOrderExchange,
	IOrderReturn,
	IOrderReturnLine,
	IReturnReason
} from '../models/returns.model';
import { ReturnsApiService } from '../services/returns-api.service';
import { ReturnsLookupService } from '../services/returns-lookup.service';

/** What the specs of the pages share: the API's answers, a person's permissions, and the app's English texts. */

const LOCALES = join(__dirname, '../../../../../ui-core/i18n/assets/i18n');

/** The app's own texts of one language, so a spec reads what a person reads. */
export function appTexts(language: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(LOCALES, `${language}.json`), 'utf8'));
}

export const ORGANIZATION_ID = 'organization-1';
export const TENANT_ID = 'tenant-1';

/** Everybody at the desk may at least look; what they may change is what each spec is about. */
export const VIEW_PERMISSIONS = [
	PermissionsEnum.RETURNS_VIEW,
	PermissionsEnum.CLAIMS_VIEW,
	PermissionsEnum.EXCHANGES_VIEW,
	PermissionsEnum.ORDERS_VIEW
];

export function storeWith(permissions: PermissionsEnum[], isFeatureOn = true) {
	return {
		selectedOrganization$: new BehaviorSubject({ id: ORGANIZATION_ID, tenantId: TENANT_ID }),
		userRolePermissions$: new BehaviorSubject(permissions.map((permission) => ({ permission, enabled: true }))),
		hasPermission: (permission: PermissionsEnum) => permissions.includes(permission),
		hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
		hasFeatureEnabled: () => isFeatureOn
	};
}

/** The error the API answers with: its envelope, with a code or without. */
export function apiError(status: number, code?: string, message = 'The API said no.'): HttpErrorResponse {
	return new HttpErrorResponse({ status, error: { statusCode: status, message, ...(code ? { code } : {}) } });
}

/** The error of a request that got no answer. */
export function noAnswer(): HttpErrorResponse {
	return new HttpErrorResponse({ status: 0, error: new ProgressEvent('error') });
}

/** What the desk reads from the rest of the platform, when it finds nothing. */
export function lookupMock() {
	return {
		orders: jest.fn(() => of(new Map<ID, IOrderBrief>())),
		order: jest.fn(() => of<IOrderBrief | null>(null)),
		variants: jest.fn(() => of(new Map<ID, string>())),
		warehouses: jest.fn(() => of([{ id: 'warehouse-1', name: 'Main warehouse' }])),
		shippingOptions: jest.fn(() => of([{ id: 'option-1', name: 'Parcel service' }]))
	};
}

export interface IPageSetup {
	api: object;
	lookup?: object;
	permissions?: PermissionsEnum[];
	store?: object;
	/** The record the page's address names. */
	id?: ID;
}

/** A page of the desk as it stands in the app: English texts, the person's permissions, and the API mocked. */
export function renderPage<T>(page: Type<T>, setup: IPageSetup) {
	const params = convertToParamMap(setup.id ? { id: setup.id } : {});
	TestBed.configureTestingModule({
		imports: [page],
		providers: [
			provideRouter([]),
			{ provide: ReturnsApiService, useValue: setup.api },
			{ provide: ReturnsLookupService, useValue: setup.lookup ?? lookupMock() },
			{ provide: Store, useValue: setup.store ?? storeWith([...VIEW_PERMISSIONS, ...(setup.permissions ?? [])]) },
			...(setup.id ? [{ provide: ActivatedRoute, useValue: { paramMap: of(params), snapshot: {} } }] : [])
		]
	});
	speakEnglish();
	provideOverlayHost();
	const fixture = TestBed.createComponent(page);
	fixture.detectChanges();
	const el: HTMLElement = fixture.nativeElement;
	const find = (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`);
	return {
		fixture,
		el,
		find,
		text: (test: string) => textOf(find(test)),
		click: (test: string) => {
			find(test)?.click();
			fixture.detectChanges();
		},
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

export function speakEnglish(): void {
	const translate = TestBed.inject(TranslateService);
	translate.setTranslation('en', appTexts('en') as Parameters<TranslateService['setTranslation']>[1]);
	translate.use('en');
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

/** The open dialog, which is drawn over the page and not inside it. */
export function openDialog(name = 'action-dialog') {
	const root = () => document.querySelector<HTMLElement>(`#overlay-host [data-test="${name}"]`);
	const find = (test: string, within?: string) =>
		(within ? root()?.querySelector(`[data-test="${within}"]`) : root())?.querySelector<HTMLElement>(
			`[data-test="${test}"]`
		) ?? null;
	/** Types into a field; `within` names the line it is on. */
	const type = (test: string, value: string, within?: string) => {
		const field = find(test, within) as HTMLInputElement;
		field.value = value;
		field.dispatchEvent(new Event('input'));
		TestBed.tick();
	};
	/** Whether a person can change a field or a select: a browser takes no typing in one that is read-only. */
	const isOpen = (test: string, within?: string) => {
		const field = find(test, within);
		const select = field?.querySelector<HTMLButtonElement>('button.select-button');
		return select ? !select.disabled : !(field as HTMLInputElement).readOnly;
	};
	return {
		root,
		find,
		text: () => textOf(root()),
		type,
		isOpen,
		/** Types as a person at the keyboard does, which changes nothing in a field that is read-only. */
		tryToType: (test: string, value: string, within?: string) => {
			if (isOpen(test, within)) type(test, value, within);
		},
		value: (test: string, within?: string) => (find(test, within) as HTMLInputElement).value,
		/** Chooses an option of a select by its text. */
		choose: (test: string, option: string, within?: string) => {
			find(test, within)?.querySelector<HTMLElement>('button.select-button')?.click();
			TestBed.tick();
			const options = Array.from(document.querySelectorAll<HTMLElement>('nb-option'));
			const wanted = options.find((one) => textOf(one) === option);
			if (!wanted) throw new Error(`No option "${option}" among ${options.map(textOf).join(', ')}`);
			wanted.click();
			TestBed.tick();
		},
		click: (test: string) => {
			find(test)?.click();
			TestBed.tick();
		}
	};
}

// ------------------------------------------------------------------ the API's answers

export function returnLine(overrides: Partial<IOrderReturnLine> = {}): IOrderReturnLine {
	return {
		id: 'line-1',
		orderLineId: 'order-line-1',
		quantity: '3.000000',
		receivedQuantity: '0.000000',
		damagedQuantity: '0.000000',
		restock: true,
		reasonId: null,
		warehouseId: null,
		...overrides
	};
}

export function orderReturn(overrides: Partial<IOrderReturn> = {}): IOrderReturn {
	return {
		id: 'return-1',
		version: 4,
		number: 'RET-0012',
		status: 'APPROVED',
		orderId: 'order-1',
		currency: 'USD',
		refundAmount: null,
		reason: null,
		reasonId: 'reason-1',
		warehouseId: 'warehouse-1',
		warehouse: { id: 'warehouse-1', name: 'Main warehouse' },
		createdAt: '2026-12-20T10:00:00.000Z',
		requestedAt: '2026-12-20T10:00:00.000Z',
		lines: [returnLine()],
		...overrides
	};
}

export function claim(overrides: Partial<IOrderClaim> = {}): IOrderClaim {
	return {
		id: 'claim-1',
		number: 'CLM-0003',
		type: 'REFUND',
		status: 'REQUESTED',
		orderId: 'order-1',
		currency: 'USD',
		refundAmount: '25.500000',
		createdAt: '2026-12-21T10:00:00.000Z',
		lines: [
			{
				id: 'claim-line-1',
				orderLineId: 'order-line-1',
				quantity: '1.000000',
				reason: 'DAMAGED',
				isAdditionalItem: false
			}
		],
		...overrides
	};
}

export function exchange(overrides: Partial<IOrderExchange> = {}): IOrderExchange {
	return {
		id: 'exchange-1',
		number: 'EXC-0007',
		status: 'REQUESTED',
		orderId: 'order-1',
		currency: 'USD',
		differenceDue: null,
		allowBackorder: false,
		returnId: 'return-1',
		return: { id: 'return-1', number: 'RET-0012', status: 'APPROVED' },
		createdAt: '2026-12-22T10:00:00.000Z',
		lines: [{ id: 'exchange-line-1', variantId: 'variant-9', quantity: '2.000000', unitPrice: '12.000000' }],
		...overrides
	};
}

export function returnReason(overrides: Partial<IReturnReason> = {}): IReturnReason {
	return { id: 'reason-1', code: 'TOO_SMALL', label: 'Too small', parentId: null, isActive: true, ...overrides };
}

export function orderBrief(overrides: Partial<IOrderBrief> = {}): IOrderBrief {
	return {
		id: 'order-1',
		number: 'SO-1042',
		customer: 'Ada Lovelace',
		items: new Map([['order-line-1', { title: 'Wool socks', sku: 'SOCK-42' }]]),
		...overrides
	};
}

/** A page of a list. */
export function pageOf<T>(...items: T[]) {
	return { items, total: items.length };
}
