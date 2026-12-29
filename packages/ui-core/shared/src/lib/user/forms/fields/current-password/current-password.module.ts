import { NgModule } from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import { PasswordFormFieldModule } from '../password/password.module';
import { CurrentPasswordFormFieldComponent } from './current-password.component';

@NgModule({
	declarations: [CurrentPasswordFormFieldComponent],
	exports: [CurrentPasswordFormFieldComponent],
	imports: [PasswordFormFieldModule, TranslatePipe]
})
export class CurrentPasswordFormFieldModule {}
