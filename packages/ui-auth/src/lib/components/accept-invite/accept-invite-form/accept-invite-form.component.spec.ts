import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { of } from 'rxjs';
import { AuthService } from '@gauzy/ui-core/core';
import { PasswordFormFieldComponent } from '@gauzy/ui-core/shared';
import { NgxAuthModule } from '../../../auth.module';
import { AcceptInviteFormComponent } from './accept-invite-form.component';

describe('AcceptInviteFormComponent', () => {
	beforeEach(async () => {
		// jsdom has no `innerText`, which the password field's template binds
		TestBed.overrideComponent(PasswordFormFieldComponent, { set: { template: '' } });
		await TestBed.configureTestingModule({
			// Declared in NgxAuthModule (not standalone): import it for the template's real scope
			imports: [NgxAuthModule],
			providers: [{ provide: AuthService, useValue: { getRequiredTermsDocuments: () => of([]) } }]
		}).compileComponents();
	});

	// The link went to "#": an invited person accepted Terms the page did not let them read
	it('links the Terms the person accepts', () => {
		const fixture = TestBed.createComponent(AcceptInviteFormComponent);
		fixture.detectChanges();

		const link = fixture.debugElement.query(By.css('nb-checkbox a')).nativeElement as HTMLAnchorElement;

		expect(link.getAttribute('href')).toBe('/legal/terms');
		expect(link.target).toBe('_blank');
	});
});
