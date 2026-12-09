import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { Store } from '@gauzy/ui-core/core';
import { ConnectCardComponent } from './connect-card.component';
import { CONNECT_CARD_STORAGE_KEY } from './licence.logic';
import { EverConnectLicenceService } from './licence.service';

interface TestUser {
	id: string;
	tenantId?: string | null;
	role?: { name: string } | null;
}

/** A person who just registered: signed in, no workspace yet (they are about to create it). */
const NEW_OWNER: TestUser = { id: 'u1', tenantId: null, role: null };

/**
 * The optional "Connect to Ever Platform" card of the first-run page: two buttons of the same weight,
 * shown once, never in the way of the form, and never on an installation Ever operates.
 */
describe('ConnectCardComponent', () => {
	let user$: BehaviorSubject<TestUser | null>;

	function render(user: TestUser | null, cloud = false) {
		user$ = new BehaviorSubject<TestUser | null>(user);
		TestBed.configureTestingModule({
			imports: [ConnectCardComponent],
			providers: [
				{ provide: Store, useValue: { user$ } },
				{ provide: EverConnectLicenceService, useValue: { everCloud: () => cloud } }
			]
		});
		const fixture = TestBed.createComponent(ConnectCardComponent);
		fixture.detectChanges();
		const el: HTMLElement = fixture.nativeElement;
		// A click on the link must not make the test page go anywhere.
		el.addEventListener('click', (event) => event.preventDefault());
		return {
			fixture,
			el,
			find: (test: string) => el.querySelector<HTMLElement>(`[data-test="${test}"]`)
		};
	}

	let opened: jest.SpyInstance;
	beforeEach(() => {
		localStorage.clear();
		opened = jest.spyOn(window, 'open').mockImplementation(() => null);
	});
	afterEach(() => jest.restoreAllMocks());

	it('the person setting the installation up: the five benefits, "Connect" and "Not now"', () => {
		const { find, el } = render(NEW_OWNER);
		expect(find('connect-card')).not.toBeNull();
		expect(el.querySelector('h2')?.textContent).toContain('EVER_CONNECT.CONNECT_CARD.TITLE');
		expect(el.querySelector('h2')?.textContent).toContain('EVER_CONNECT.CONNECT_CARD.OPTIONAL');
		expect(Array.from(el.querySelectorAll('li')).map((li) => li.textContent?.trim())).toEqual([
			'EVER_CONNECT.CONNECT_CARD.BENEFIT_ORGANIZATIONS',
			'EVER_CONNECT.CONNECT_CARD.BENEFIT_PROFILE',
			'EVER_CONNECT.CONNECT_CARD.BENEFIT_CREDITS',
			'EVER_CONNECT.CONNECT_CARD.BENEFIT_EVER_ID',
			'EVER_CONNECT.CONNECT_CARD.BENEFIT_LICENCES'
		]);
		// A button, not a link: the page names no Ever host until it is pressed.
		expect(find('connect-card-connect')?.tagName).toBe('BUTTON');
		expect(el.querySelectorAll('a')).toHaveLength(0);
		expect(opened).not.toHaveBeenCalled();
		expect(find('connect-card-not-now')).not.toBeNull();
	});

	it('the two buttons have the same weight: same look, same size, neither filled', () => {
		const { find } = render(NEW_OWNER);
		const look = (test: string) =>
			Array.from(find(test)?.classList ?? [])
				.filter((name) => /^(appearance|status|size|shape)-/.test(name))
				.sort();
		expect(look('connect-card-connect')).toEqual(look('connect-card-not-now'));
		expect(look('connect-card-connect')).toEqual(expect.arrayContaining(['appearance-outline', 'status-basic']));
		expect(look('connect-card-connect')).not.toContain('status-primary');
	});

	it('asks for nothing: no licence key, no code, no field at all', () => {
		const { el } = render(NEW_OWNER);
		expect(el.querySelectorAll('input, select, textarea, form')).toHaveLength(0);
	});

	it('"Not now": the card is gone at once and is not shown again', () => {
		const { find, el, fixture } = render(NEW_OWNER);
		find('connect-card-not-now')?.click();
		fixture.detectChanges();
		expect(find('connect-card')).toBeNull();
		expect(el.textContent?.trim()).toBe('');
		expect(JSON.parse(localStorage.getItem(CONNECT_CARD_STORAGE_KEY) ?? '{}').choice).toBe('not_now');
	});

	it('"Connect": one line says where the code goes, and the card is not shown again', () => {
		const { find, fixture } = render(NEW_OWNER);
		find('connect-card-connect')?.click();
		expect(opened).toHaveBeenCalledWith(
			'https://app.ever.co/connect/new?product=gauzy',
			'_blank',
			'noopener,noreferrer'
		);
		fixture.detectChanges();
		expect(find('connect-card')).toBeNull();
		expect(find('connect-card-opened')?.textContent).toContain('EVER_CONNECT.CONNECT_CARD.OPENED');
		expect(JSON.parse(localStorage.getItem(CONNECT_CARD_STORAGE_KEY) ?? '{}').choice).toBe('connect');
	});

	it('answered before in this browser: nothing', () => {
		localStorage.setItem(CONNECT_CARD_STORAGE_KEY, JSON.stringify({ choice: 'not_now', at: 1 }));
		const { el } = render(NEW_OWNER);
		expect(el.textContent?.trim()).toBe('');
	});

	it('an installation Ever operates: nothing', () => {
		const { el } = render(NEW_OWNER, true);
		expect(el.textContent?.trim()).toBe('');
	});

	it.each<[string, TestUser | null, boolean]>([
		['signed out', null, false],
		['a regular member of a workspace', { id: 'u2', tenantId: 't1', role: { name: 'EMPLOYEE' } }, false],
		['a member without a role', { id: 'u3', tenantId: 't1', role: null }, false],
		['an administrator of a workspace', { id: 'u4', tenantId: 't1', role: { name: 'ADMIN' } }, true],
		['the owner of a workspace', { id: 'u5', tenantId: 't1', role: { name: 'SUPER_ADMIN' } }, true]
	])('%s: shown = %s', (_, user, shown) => {
		const { find } = render(user);
		expect(find('connect-card') !== null).toBe(shown);
	});

	it('a browser that keeps nothing: the answer still removes the card on this page', () => {
		const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('denied');
		});
		const { find, fixture } = render(NEW_OWNER);
		find('connect-card-not-now')?.click();
		fixture.detectChanges();
		expect(find('connect-card')).toBeNull();
		setItem.mockRestore();
	});
});
