import { computed, Directive, input, linkedSignal, output, signal } from '@angular/core';
import { TaxFieldErrors } from '../tax-drafts';

/**
 * What every tax editor does: it holds a draft of the value it was given, checks it when it is saved, and hands it
 * back. Errors appear with the first attempt to save and follow the fields from then on.
 */
@Directive()
export abstract class TaxEditor<D extends object, K extends string = string> {
	readonly value = input.required<D>();
	readonly saving = input(false);
	/** Someone who may only view opens the same form, locked. */
	readonly readOnly = input(false);
	readonly failure = input<string | null>(null);
	readonly accept = output<D>();
	readonly dismiss = output<void>();

	readonly draft = linkedSignal<D>(() => this.value());
	protected readonly locked = computed(() => this.saving() || this.readOnly());
	private readonly attempted = signal(false);
	protected readonly errors = computed<TaxFieldErrors<K>>(() => (this.attempted() ? this.check(this.draft()) : {}));
	protected readonly invalid = computed(() => Object.keys(this.errors()).length > 0);

	protected abstract check(draft: D): TaxFieldErrors<K>;

	patch(change: Partial<D>): void {
		this.draft.update((draft) => ({ ...draft, ...change }));
	}

	submit(): void {
		if (this.locked()) return;
		this.attempted.set(true);
		if (!this.invalid()) this.accept.emit(this.draft());
	}
}
