import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { NbAutocompleteModule, NbInputModule } from '@nebular/theme';
import { IChoice } from '../../models/subscription.model';

/** Matches shown at once; typing more letters narrows the rest. */
const MATCHES_SHOWN = 30;
/** Leaves the field after a click on an option had the time to land. */
const LEAVE_DELAY_MS = 200;

/** A text field that finds one row of a list too long for a select: a customer, a plan, a product or a currency. */
@Component({
	selector: 'ngx-subscription-picker',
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
			[attr.aria-label]="label() || null"
			[attr.aria-describedby]="describedBy() || null"
			[attr.aria-invalid]="invalid()"
			[placeholder]="placeholder()"
			[disabled]="disabled()"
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
export class SubscriptionPickerComponent {
	readonly choices = input<IChoice[]>([]);
	readonly value = input<string | null | undefined>(null);
	readonly inputId = input<string>('');
	readonly label = input<string>('');
	readonly describedBy = input<string>('');
	readonly placeholder = input<string>('');
	readonly size = input<'small' | 'medium'>('medium');
	readonly disabled = input(false);
	readonly invalid = input(false);
	/** What to show for a value the list does not hold (yet). */
	readonly fallback = input<string>('');
	readonly valueChange = output<string | null>();
	/** The letters typed, for a list the API narrows. */
	readonly letters = output<string>();

	/** What the user is typing; null while the field shows the chosen row. */
	readonly typed = signal<string | null>(null);

	/** What was picked here last: a search may have replaced the choices since. */
	private readonly lastPick = signal<IChoice | null>(null);
	private readonly chosen = computed(() =>
		[...this.choices(), this.lastPick()].find((choice) => choice?.value === this.value())
	);
	readonly shown = computed(() => this.typed() ?? this.chosen()?.label ?? (this.value() ? this.fallback() : ''));
	readonly matches = computed(() => {
		const text = (this.typed() ?? '').trim().toLowerCase();
		const matches: IChoice[] = [];
		for (const choice of this.choices()) {
			if (!text || choice.label.toLowerCase().includes(text)) matches.push(choice);
			if (matches.length === MATCHES_SHOWN) break;
		}
		return matches;
	});

	readonly display = (choice: IChoice | string): string =>
		typeof choice === 'string' ? choice : (choice?.label ?? '');

	private leaving?: ReturnType<typeof setTimeout>;

	constructor() {
		inject(DestroyRef).onDestroy(() => clearTimeout(this.leaving));
	}

	/** An emptied field clears the choice at once: what is pressed next must not still work with the old one. */
	type(text: string): void {
		this.stay();
		this.typed.set(text);
		this.letters.emit(text);
		if (!text.trim() && this.value()) this.valueChange.emit(null);
	}

	pick(choice: IChoice | null): void {
		this.typed.set(null);
		if (choice) this.lastPick.set(choice);
		if (choice && choice.value !== this.value()) this.valueChange.emit(choice.value);
	}

	/** The person is back before the field was tidied up. */
	stay(): void {
		clearTimeout(this.leaving);
	}

	/** Text that was not turned into a choice gives way to what is chosen. */
	leave(): void {
		this.stay();
		this.leaving = setTimeout(() => this.typed.set(null), LEAVE_DELAY_MS);
	}
}
