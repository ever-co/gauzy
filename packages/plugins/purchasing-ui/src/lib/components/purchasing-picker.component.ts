import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { NbAutocompleteModule, NbInputModule } from '@nebular/theme';
import { PurchasingChoice } from '../purchasing-ui.types';

/** Matches shown at once; typing more letters narrows the rest. */
const MATCHES_SHOWN = 30;
/** Leaves the field after a click on an option had the time to land. */
const LEAVE_DELAY_MS = 200;

/** A text field that finds one row of a list: a vendor, a warehouse, a currency or a product variant. */
@Component({
	selector: 'ngx-purchasing-picker',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbAutocompleteModule, NbInputModule],
	template: `
		<input
			nbInput
			fullWidth
			type="text"
			autocomplete="off"
			[id]="inputId()"
			[fieldSize]="size()"
			[status]="invalid() ? 'danger' : 'basic'"
			[attr.aria-label]="label() || null"
			[attr.aria-invalid]="invalid()"
			[placeholder]="placeholder()"
			[disabled]="disabled()"
			[value]="shown()"
			[nbAutocomplete]="list"
			(input)="typed.set($any($event.target).value)"
			(focus)="stay()"
			(blur)="leave($event)"
		/>
		<nb-autocomplete #list [handleDisplayFn]="display" (selectedChange)="pick($event)">
			@for (choice of matches(); track choice.value) {
				<nb-option [value]="choice">{{ choice.label }}</nb-option>
			}
		</nb-autocomplete>
	`,
	styles: `
		:host {
			display: block;
		}
		/* The app draws the edge of a field as a shadow, so a field that is wrong says so there. */
		input[aria-invalid='true'] {
			box-shadow: inset 0 0 0 1px var(--color-danger-default);
		}
	`
})
export class PurchasingPickerComponent {
	readonly choices = input<PurchasingChoice[]>([]);
	readonly value = input<string | null | undefined>(null);
	readonly inputId = input<string>('');
	readonly label = input<string>('');
	readonly placeholder = input<string>('');
	readonly size = input<'small' | 'medium'>('medium');
	readonly disabled = input(false);
	readonly invalid = input(false);
	/** What to show for a value the list does not hold (yet). */
	readonly fallback = input<string>('');
	readonly valueChange = output<string | null>();

	/** What the user is typing; null while the field shows the chosen row. */
	readonly typed = signal<string | null>(null);

	private readonly chosen = computed(() => this.choices().find((choice) => choice.value === this.value()));
	readonly shown = computed(() => this.typed() ?? this.chosen()?.label ?? (this.value() ? this.fallback() : ''));
	readonly matches = computed(() => {
		const text = (this.typed() ?? '').trim().toLowerCase();
		const matches: PurchasingChoice[] = [];
		for (const choice of this.choices()) {
			if (!text || choice.label.toLowerCase().includes(text)) {
				matches.push(choice);
				if (matches.length === MATCHES_SHOWN) {
					break;
				}
			}
		}
		return matches;
	});

	readonly display = (choice: PurchasingChoice | string): string =>
		typeof choice === 'string' ? choice : (choice?.label ?? '');

	private leaving?: ReturnType<typeof setTimeout>;

	constructor() {
		inject(DestroyRef).onDestroy(() => clearTimeout(this.leaving));
	}

	pick(choice: PurchasingChoice | null): void {
		this.typed.set(null);
		if (choice && choice.value !== this.value()) {
			this.valueChange.emit(choice.value);
		}
	}

	/**
	 * An emptied field clears the choice; text that was not turned into a choice is put back. The choice is cleared at
	 * once, because the click that left the field may be the one that saves the form, unless it went to an option.
	 */
	leave({ relatedTarget }: FocusEvent): void {
		clearTimeout(this.leaving);
		const isEmptied = this.typed() !== null && !this.typed()?.trim();
		const isPicking = relatedTarget instanceof Element && !!relatedTarget.closest('nb-option');
		if (isEmptied && !isPicking) {
			this.clear();
		}
		this.leaving = setTimeout(() => {
			if (isEmptied && isPicking && this.typed() !== null) {
				this.clear();
			}
			this.typed.set(null);
		}, LEAVE_DELAY_MS);
	}

	/** Back in the field before it was left for good: what is typed from here on is not put back. */
	stay(): void {
		clearTimeout(this.leaving);
	}

	private clear(): void {
		if (this.value()) {
			this.valueChange.emit(null);
		}
	}
}
