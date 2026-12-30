import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { PasswordFormFieldComponent } from '@gauzy/ui-core/shared';
import { NgxAuthModule } from '../../../auth.module';
import { AcceptClientInviteFormComponent } from './accept-client-invite-form.component';

describe('AcceptClientInviteFormComponent', () => {
	beforeEach(async () => {
		// jsdom has no `innerText`, which the password field's template binds
		TestBed.overrideComponent(PasswordFormFieldComponent, { set: { template: '' } });
		await TestBed.configureTestingModule({
			// Declared in NgxAuthModule (not standalone): import it for the template's real scope
			imports: [NgxAuthModule]
		}).compileComponents();
	});

	// The link went to "#": an invited client accepted Terms the page did not let them read
	it('links the Terms the client accepts', () => {
		const fixture = TestBed.createComponent(AcceptClientInviteFormComponent);
		fixture.detectChanges();

		const link = fixture.debugElement.query(By.css('nb-checkbox a')).nativeElement as HTMLAnchorElement;

		expect(link.getAttribute('href')).toBe('/legal/terms');
		expect(link.target).toBe('_blank');
	});
});
