import { NgModule } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { NbButtonModule, NbInputModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { PasswordFormFieldModule } from '../password/password.module';
import { CurrentEmailCodeFormFieldComponent } from './current-email-code.component';
import { CurrentPasswordFormFieldComponent } from './current-password.component';

@NgModule({
	declarations: [CurrentPasswordFormFieldComponent, CurrentEmailCodeFormFieldComponent],
	exports: [CurrentPasswordFormFieldComponent],
	imports: [
		NbButtonModule,
		NbInputModule,
		NbSpinnerModule,
		PasswordFormFieldModule,
		ReactiveFormsModule,
		TranslatePipe
	]
})
export class CurrentPasswordFormFieldModule {}
