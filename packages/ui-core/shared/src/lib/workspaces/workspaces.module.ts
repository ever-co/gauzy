import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { NbButtonModule, NbContextMenuModule, NbIconModule, NbSpinnerModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { EmailVerificationNoticeComponent } from '../components/email-verification-notice/email-verification-notice.component';
import { WorkspacesComponent } from './workspaces.component';

@NgModule({
	imports: [
		CommonModule,
		TranslatePipe,
		EmailVerificationNoticeComponent,
		NbButtonModule,
		NbContextMenuModule,
		NbIconModule,
		NbSpinnerModule
	],
	declarations: [WorkspacesComponent],
	exports: [WorkspacesComponent]
})
export class WorkspacesModule {}
