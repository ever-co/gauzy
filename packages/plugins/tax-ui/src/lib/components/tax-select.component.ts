import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NgSelectModule } from '@ng-select/ng-select';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { merge } from 'rxjs';
import { TaxFieldComponent } from './tax-field.component';

/** One choice: its text, or the translation key of its text. */
export interface ITaxOption<V = string> {
	value: V;
	label?: string;
	labelKey?: string;
}

/** The select of the tax forms: searchable where the list is long, with several values where the field takes them. */
@Component({
	selector: 'ngx-tax-select',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [FormsModule, NgSelectModule, TranslatePipe],
	template: `
		<ng-select
			appendTo="body"
			bindLabel="label"
			bindValue="value"
			[items]="items()"
			[labelForId]="controlId()"
			[inputAttrs]="inputAttrs()"
			[multiple]="multiple()"
			[closeOnSelect]="!multiple()"
			[clearable]="clearable()"
			[searchable]="searchable()"
			[placeholder]="placeholder() ? (placeholder() | translate) : ''"
			[notFoundText]="'TAX_ENGINE.COMMON.NO_MATCH' | translate"
			[clearAllText]="'TAX_ENGINE.COMMON.CLEAR' | translate"
			[disabled]="disabled()"
			[ngModel]="value()"
			[ngModelOptions]="{ standalone: true }"
			(ngModelChange)="choose.emit($event)"
		></ng-select>
	`,
	// The library draws a white box in every theme. It reads its colors from these, so they follow the inputs.
	styles: `
		:host {
			display: block;
			min-width: 0;
			--ng-select-bg: var(--input-basic-background-color, var(--background-basic-color-1));
			--ng-select-disabled-text: var(--input-basic-disabled-background-color, var(--background-basic-color-2));
			--ng-select-highlight: var(--color-primary-default);
			--ng-select-primary-text: var(--text-basic-color);
			--ng-select-input-text: var(--text-basic-color);
			--ng-select-placeholder: var(--input-basic-placeholder-text-color, var(--text-hint-color));
			--ng-select-arrow: var(--text-hint-color);
			--ng-select-clear: var(--text-hint-color);
			--ng-select-clear-hover: var(--text-basic-color);
			--ng-select-value-text: var(--text-basic-color);
			--ng-select-selected: var(--gauzy-hover-tint, var(--background-basic-color-3));
			--ng-select-selected-hover: var(--gauzy-active-tint, var(--background-basic-color-4));
			--ng-select-selected-border: var(--gauzy-border-default-color, var(--border-basic-color-3));
		}
	`
})
export class TaxSelectComponent {
	private readonly translate = inject(TranslateService);
	/** The field around the select, whose error or hint its input names. */
	private readonly field = inject(TaxFieldComponent, { optional: true });

	readonly controlId = input.required<string>();
	readonly options = input.required<ReadonlyArray<ITaxOption<unknown>>>();
	readonly value = input<unknown>(null);
	readonly multiple = input(false);
	readonly clearable = input(false);
	readonly searchable = input(false);
	readonly disabled = input(false);
	readonly placeholder = input<string | null>(null);
	/** The new value: one, none (`null`, cleared) or the whole list of a multiple select. */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the type is that of the options of each use
	readonly choose = output<any>();

	private readonly language = toSignal(
		merge(this.translate.onLangChange, this.translate.onTranslationChange, this.translate.onFallbackLangChange)
	);

	/** Both stay stated when they no longer hold: the library sets attributes and never takes one away. */
	protected readonly inputAttrs = computed(() => ({
		'aria-describedby': this.field?.describedBy() ?? '',
		'aria-invalid': String(!!this.field?.error())
	}));

	/** The options in the language of the page, and a value no option names as itself (a list that did not load). */
	protected readonly items = computed(() => {
		this.language();
		const items = this.options().map((option) => ({
			value: option.value,
			label: option.labelKey
				? String(this.translate.instant(option.labelKey))
				: (option.label ?? String(option.value))
		}));
		const known = new Set(items.map((item) => item.value));
		const value = this.value();
		const unknown = (Array.isArray(value) ? value : [value]).filter((item) => !!item && !known.has(item));
		return [...items, ...unknown.map((item) => ({ value: item, label: String(item) }))];
	});
}
