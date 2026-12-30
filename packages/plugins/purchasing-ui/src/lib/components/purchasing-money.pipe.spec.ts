import { ChangeDetectorRef, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@gauzy/ui-core/core';
import { storeOf } from '../../testing/fixtures';
import { PurchasingMoneyPipe } from './purchasing-money.pipe';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

@Component({
	selector: 'ngx-amount',
	imports: [PurchasingMoneyPipe],
	template: `{{ '1234.5' | purchasingMoney: 'EUR' }}`
})
class AmountComponent {}

describe('PurchasingMoneyPipe', () => {
	it('writes an amount again when the user changes the language', () => {
		const store = storeOf([]);
		TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
		const fixture = TestBed.createComponent(AmountComponent);
		fixture.detectChanges();
		expect(fixture.nativeElement.textContent).toBe('€1,234.50');
		store.preferredLanguage = 'de';
		// As the translated texts of the page do when the language changes.
		fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
		fixture.detectChanges();
		expect(fixture.nativeElement.textContent.replace(/\s/g, ' ')).toBe('1.234,50 €');
	});
});
