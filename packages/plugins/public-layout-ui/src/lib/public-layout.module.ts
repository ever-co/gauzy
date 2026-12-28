import { NgModule } from '@angular/core';
import { ROUTES, RouterModule } from '@angular/router';
import {
	NbActionsModule,
	NbBadgeModule,
	NbButtonModule,
	NbCardModule,
	NbCheckboxModule,
	NbDatepickerModule,
	NbDialogModule,
	NbIconModule,
	NbInputModule,
	NbListModule,
	NbMenuModule,
	NbSelectModule,
	NbSpinnerModule,
	NbTabsetModule,
	NbTagModule,
	NbToastrModule,
	NbToggleModule,
	NbTooltipModule,
	NbUserModule
} from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { NgSelectModule } from '@ng-select/ng-select';
import { NgxPermissionsModule } from 'ngx-permissions';
import { LanguagesService, PageRouteRegistryService, SkillsService } from '@gauzy/ui-core/core';
import {
	AppointmentCalendarModule,
	CurrencyModule,
	CurrentPasswordFormFieldModule,
	ImageUploaderModule,
	InvoiceViewInnerModule,
	LanguageSelectorModule,
	ManageAppointmentModule,
	MiscellaneousModule,
	RichTextEditorModule,
	SelectorsModule,
	SharedModule,
	SkillsInputModule,
	TableComponentsModule,
	TagsColorInputModule,
	WorkInProgressModule
} from '@gauzy/ui-core/shared';
import { ThemeModule } from '@gauzy/ui-core/theme';
import { COMPONENTS } from './components';
import { SanitizeHtmlPipe } from './pipes';
import { createPublicLayoutRoutes } from './public-layout.routes';

// Nebular Modules
const NB_MODULES = [
	NbActionsModule,
	NbBadgeModule,
	NbButtonModule,
	NbCardModule,
	NbCheckboxModule,
	NbDatepickerModule,
	NbDialogModule.forChild(),
	NbIconModule,
	NbInputModule,
	NbListModule,
	NbMenuModule,
	NbSpinnerModule,
	NbSelectModule,
	NbTabsetModule,
	NbTagModule,
	NbToastrModule.forRoot(),
	NbToggleModule,
	NbTooltipModule,
	NbUserModule
];

/*
 * Third Party Modules
 */
const THIRD_PARTY_MODULES = [
	NgSelectModule,
	NgxPermissionsModule.forRoot(),
	TranslatePipe
];

/**
 * Feature Modules
 */
const FEATURE_MODULES = [
	AppointmentCalendarModule,
	CurrencyModule,
	CurrentPasswordFormFieldModule,
	ImageUploaderModule,
	InvoiceViewInnerModule,
	LanguageSelectorModule,
	ManageAppointmentModule,
	MiscellaneousModule,
	RichTextEditorModule,
	SelectorsModule,
	SharedModule,
	SkillsInputModule,
	TableComponentsModule,
	TagsColorInputModule,
	ThemeModule,
	WorkInProgressModule
];

@NgModule({
	declarations: [...COMPONENTS],
	imports: [
		RouterModule.forChild([]),
		...NB_MODULES,
		...THIRD_PARTY_MODULES,
		...FEATURE_MODULES,
		// Standalone: the public pages render editor-authored HTML for anonymous visitors, so
		// they sanitize it themselves instead of reaching for the shared `safeHtml` bypass.
		SanitizeHtmlPipe
	],
	exports: [...COMPONENTS],
	providers: [
		LanguagesService,
		SkillsService,
		{
			provide: ROUTES,
			useFactory: (service: PageRouteRegistryService) => createPublicLayoutRoutes(service),
			deps: [PageRouteRegistryService],
			multi: true
		}
	]
})
export class PublicLayoutModule {}
