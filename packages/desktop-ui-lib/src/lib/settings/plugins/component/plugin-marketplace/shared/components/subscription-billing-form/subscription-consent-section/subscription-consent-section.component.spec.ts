import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormGroup } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { environment } from '@gauzy/ui-config';
import { ElectronService } from '../../../../../../../../electron/services';
import { SubscriptionConsentSectionComponent } from './subscription-consent-section.component';

// Both links went to "#": a buyer accepted documents the form did not let them read
describe.each([
	['Terms of Service', environment.PLATFORM_TOS_URL],
	['Privacy Policy', environment.PLATFORM_PRIVACY_URL]
])('SubscriptionConsentSectionComponent: the %s link', (name, url) => {
	let fixture: ComponentFixture<SubscriptionConsentSectionComponent>;
	let form: FormGroup;

	beforeEach(async () => {
		// No settings provided here: the web marketplace has no provider for this library's own token
		await TestBed.configureTestingModule({ imports: [SubscriptionConsentSectionComponent] }).compileComponents();
		form = new FormGroup({ autoRenew: new FormControl(false), acceptTerms: new FormControl(false) });
	});

	function clickLink(): MouseEvent {
		fixture = TestBed.createComponent(SubscriptionConsentSectionComponent);
		fixture.componentRef.setInput('form', form);
		fixture.detectChanges();

		const links = fixture.debugElement.queryAll(By.css('.terms a'));
		const link = links.find(({ nativeElement }) => nativeElement.textContent.trim() === name).nativeElement;
		const click = new MouseEvent('click', { bubbles: true, cancelable: true });
		link.dispatchEvent(click);

		expect(link.getAttribute('href')).toBe(url);
		expect(link.target).toBe('_blank');
		return click;
	}

	it("opens in the user's browser from a desktop app, without ticking the box", () => {
		const openExternal = jest.spyOn(TestBed.inject(ElectronService).shell, 'openExternal');

		const click = clickLink();

		expect(openExternal).toHaveBeenCalledWith(url);
		expect(click.defaultPrevented).toBe(true);
		expect(form.value.acceptTerms).toBe(false);
	});

	it('is left to the browser in the web marketplace, without ticking the box', () => {
		TestBed.inject(ElectronService).shell = undefined;

		const click = clickLink();

		expect(click.defaultPrevented).toBe(false);
		expect(form.value.acceptTerms).toBe(false);
	});
});
