import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormGroup } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { GAUZY_ENV } from '../../../../../../../../constants';
import { ElectronService } from '../../../../../../../../electron/services';
import { SubscriptionConsentSectionComponent } from './subscription-consent-section.component';

const TERMS = 'https://example.com/terms';
const PRIVACY = 'https://example.com/privacy';

describe('SubscriptionConsentSectionComponent', () => {
	let fixture: ComponentFixture<SubscriptionConsentSectionComponent>;
	let form: FormGroup;

	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [SubscriptionConsentSectionComponent],
			providers: [{ provide: GAUZY_ENV, useValue: { PLATFORM_TOS_URL: TERMS, PLATFORM_PRIVACY_URL: PRIVACY } }]
		}).compileComponents();

		form = new FormGroup({ autoRenew: new FormControl(false), acceptTerms: new FormControl(false) });
		fixture = TestBed.createComponent(SubscriptionConsentSectionComponent);
		fixture.componentRef.setInput('form', form);
		fixture.detectChanges();
	});

	// Both links went to "#": a buyer accepted documents the form did not let them read
	it.each([
		['Terms of Service', TERMS],
		['Privacy Policy', PRIVACY]
	])('opens the %s in the browser without ticking the box', (name, url) => {
		const openExternal = jest.spyOn(TestBed.inject(ElectronService).shell, 'openExternal');
		const links = fixture.debugElement.queryAll(By.css('.terms a'));
		const link = links.find(({ nativeElement }) => nativeElement.textContent.trim() === name).nativeElement;
		const click = new MouseEvent('click', { bubbles: true, cancelable: true });

		link.dispatchEvent(click);

		expect(link.href).toBe(url);
		expect(openExternal).toHaveBeenCalledWith(url);
		expect(click.defaultPrevented).toBe(true);
		expect(form.value.acceptTerms).toBe(false);
	});
});
