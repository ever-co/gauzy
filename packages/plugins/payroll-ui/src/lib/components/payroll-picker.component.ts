import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { NbAutocompleteModule, NbInputModule } from '@nebular/theme';
import { PayrollChoice } from '../payroll-ui.types';

/** Matches shown at once; typing more letters narrows the rest. */
const MATCHES_SHOWN = 30;
/** Leaves the field after a click on an option had the time to land. */
const LEAVE_DELAY_MS = 200;

/** A text field that finds one row of a list: an employee or a currency. */
@Component({
	selector: 'ngx-payroll-picker',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [NbAutocompleteModule, NbInputModule],
	template: `
		<input
			nbInput
			fullWidth
			type="text"
			autocomplete="off"
			[id]="inputId()"
			[status]="invalid() ? 'danger' : 'basic'"
			[attr.aria-invalid]="invalid()"
			[value]="shown()"
			[nbAutocomplete]="list"
			(input)="type($any($event.target).value)"
			(focus)="stay()"
			(blur)="leave()"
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
export class PayrollPickerComponent {
	readonly choices = input<PayrollChoice[]>([]);
	readonly value = input<string | null | undefined>(null);
	readonly inputId = input<string>('');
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
		const matches: PayrollChoice[] = [];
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

	readonly display = (choice: PayrollChoice | string): string =>
		typeof choice === 'string' ? choice : (choice?.label ?? '');

	/** The row that was chosen when the user began to type. */
	private before: string | null = null;
	private leaving?: ReturnType<typeof setTimeout>;

	constructor() {
		inject(DestroyRef).onDestroy(() => clearTimeout(this.leaving));
	}

	/**
	 * Takes the text as it is typed. It names nobody until a row is picked, so nothing is chosen meanwhile: a form sent
	 * right from here must not go out with the row that was chosen before.
	 */
	type(text: string): void {
		this.stay();
		if (this.typed() === null) {
			this.before = this.value() || null;
			if (this.before) {
				this.valueChange.emit(null);
			}
		}
		this.typed.set(text);
	}

	pick(choice: PayrollChoice | null): void {
		this.stay();
		this.typed.set(null);
		if (choice && choice.value !== this.value()) {
			this.valueChange.emit(choice.value);
		}
	}

	/** The user is back in the field before it was left for good, or has picked a row. */
	stay(): void {
		clearTimeout(this.leaving);
	}

	/** An emptied field stays without a choice; text that was not turned into one gives way to the choice before it. */
	leave(): void {
		this.stay();
		this.leaving = setTimeout(() => {
			const text = this.typed()?.trim();
			this.typed.set(null);
			if (text && this.before) {
				this.valueChange.emit(this.before);
			}
		}, LEAVE_DELAY_MS);
	}
}
