import { HttpErrorResponse } from '@angular/common/http';
import { Type } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbDialogService, NbOverlayContainerAdapter } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { ChannelStatus, IUnit, PermissionsEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import en from '../../i18n/en.json';
import appEn from '../../../../../ui-core/i18n/assets/i18n/en.json';
import {
	CollectionType,
	ICatalogChannel,
	ICatalogCollection,
	ICatalogItem,
	ICatalogScope,
	IUnitFamily,
	PublicationStatus
} from '../models/catalog.model';
import { CatalogApiService } from '../services/catalog-api.service';

/** What the specs of the pages share: the API's answers, a person's permissions and the English texts. */

export const SCOPE: ICatalogScope = { organizationId: 'org-1', tenantId: 'tenant-1' };

export const ALL_PERMISSIONS: PermissionsEnum[] = [
	PermissionsEnum.PRODUCTS_VIEW,
	PermissionsEnum.PRODUCTS_EDIT,
	PermissionsEnum.COLLECTIONS_VIEW,
	PermissionsEnum.COLLECTIONS_CREATE,
	PermissionsEnum.COLLECTIONS_EDIT,
	PermissionsEnum.COLLECTIONS_DELETE,
	PermissionsEnum.CHANNELS_VIEW,
	PermissionsEnum.UNITS_VIEW,
	PermissionsEnum.UNITS_EDIT,
	PermissionsEnum.MEDIA_GALLERY_ADD,
	PermissionsEnum.ORG_INVENTORY_PRODUCT_EDIT
];

/** The part of the app's store the catalog reads. */
export function storeWith(permissions: PermissionsEnum[] = ALL_PERMISSIONS) {
	return {
		user$: new BehaviorSubject({ id: 'user-1', tenantId: SCOPE.tenantId }),
		selectedOrganization$: new BehaviorSubject<{ id?: string } | null>({ id: SCOPE.organizationId }),
		userRolePermissions$: new BehaviorSubject([]),
		preferredLanguage: 'en',
		hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
		hasFeatureEnabled: () => true
	};
}

/** The error the API answers with. */
export function apiError(status: number, message = 'The API said no.'): HttpErrorResponse {
	return new HttpErrorResponse({ status, error: { statusCode: status, message } });
}

export interface IRenderSetup {
	api?: object;
	permissions?: PermissionsEnum[];
	store?: object;
	providers?: unknown[];
	inputs?: Record<string, unknown>;
}

/** A page or a panel as it stands in the app: English texts, a person's permissions, and the API mocked. */
export function render<T>(component: Type<T>, setup: IRenderSetup = {}) {
	TestBed.configureTestingModule({
		imports: [component],
		providers: [
			{ provide: Store, useValue: setup.store ?? storeWith(setup.permissions) },
			...(setup.api ? [{ provide: CatalogApiService, useValue: setup.api }] : []),
			...((setup.providers ?? []) as [])
		]
	});
	speakEnglish();
	provideOverlayHost();
	const fixture = TestBed.createComponent(component);
	for (const [name, value] of Object.entries(setup.inputs ?? {})) fixture.componentRef.setInput(name, value);
	settle(fixture);
	return pageOf(fixture);
}

/** Draws until the effects that follow a read have run too. */
export function settle(fixture: ComponentFixture<unknown>): void {
	fixture.detectChanges();
	fixture.detectChanges();
}

/** The app's own texts, with the plugin's under its namespace, as the app merges them. */
export function speakEnglish(): void {
	const translate = TestBed.inject(TranslateService);
	const texts = { BUTTONS: appEn.BUTTONS, MENU: appEn.MENU, CATALOG: en };
	translate.setTranslation('en', texts as Parameters<TranslateService['setTranslation']>[1]);
	translate.use('en');
}

/** Where the lists of a select are drawn: in the app the `nb-layout` around every page. */
function provideOverlayHost(): void {
	document.querySelector('#overlay-host')?.remove();
	const host = document.createElement('div');
	host.id = 'overlay-host';
	document.body.appendChild(host);
	TestBed.inject(NbOverlayContainerAdapter).setContainer(host);
}

export function pageOf<T>(fixture: ComponentFixture<T>) {
	const el: HTMLElement = fixture.nativeElement;
	const find = (test: string, within: Element = el) => within.querySelector<HTMLElement>(`[data-test="${test}"]`);
	return {
		fixture,
		el,
		find,
		settle: () => settle(fixture),
		text: (test: string) => textOf(find(test)),
		click: (test: string, within: Element | null = el) => {
			find(test, within ?? el)?.click();
			settle(fixture);
		},
		type: (test: string, text: string) => {
			const field = find(test) as HTMLInputElement;
			field.value = text;
			field.dispatchEvent(new Event('input', { bubbles: true }));
			settle(fixture);
		}
	};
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

/** A route of the API that answers this, whatever it is asked. */
export function answering<T>(answer: T): jest.Mock<Observable<T>, unknown[]> {
	return jest.fn<Observable<T>, unknown[]>(() => of(answer));
}

/** The app's dialogs, answering what the spec says: `true` confirms a question. */
export function dialogsAnswering(answer: unknown) {
	const open = jest.fn<{ onClose: Observable<unknown> }, unknown[]>(() => ({ onClose: of(answer) }));
	return { open, provider: { provide: NbDialogService, useValue: { open } } };
}

// ------------------------------------------------------------------ the API's answers

export function item(id: string, name: string, rest: Partial<ICatalogItem> = {}): ICatalogItem {
	return { id, name, code: `${id}-code`, imageUrl: null, notSold: null, ...rest };
}

export const ITEMS: ICatalogItem[] = [
	item('mug', 'Enamel mug'),
	item('lamp', 'Desk lamp'),
	item('chair', 'Oak chair'),
	item('table', 'Oak table')
];

export function channel(id: string, name: string, rest: Partial<ICatalogChannel> = {}): ICatalogChannel {
	return { id, name, code: id, status: ChannelStatus.ACTIVE, isDefault: false, ...rest };
}

export const CHANNELS: ICatalogChannel[] = [
	channel('web', 'Web shop', { isDefault: true }),
	channel('pos', 'Store counter'),
	channel('b2b', 'Trade portal', { status: ChannelStatus.DRAFT })
];

export function collection(id: string, rest: Partial<ICatalogCollection> = {}): ICatalogCollection {
	return {
		id,
		name: id,
		slug: id,
		type: CollectionType.MANUAL,
		parentId: null,
		sortOrder: 0,
		status: PublicationStatus.ACTIVE,
		isFeatured: false,
		...rest
	};
}

export const WEIGHT: IUnitFamily = { id: 'weight', code: 'WEIGHT', name: 'Weight', isSystem: true };

export function unit(code: string, rest: Partial<IUnit> = {}): IUnit {
	return {
		id: `unit-${code}`,
		categoryId: WEIGHT.id,
		code,
		name: code,
		symbol: '',
		factor: '1.000000000000',
		isReference: false,
		decimalPlaces: 3,
		isSystem: false,
		...rest
	};
}

export const GRAM = unit('g', { name: 'Gram', symbol: 'g', isReference: true, isSystem: true });
export const BAG = unit('bag', { name: 'Bag of 25 kg', factor: '25000.000000000000', decimalPlaces: 0 });
