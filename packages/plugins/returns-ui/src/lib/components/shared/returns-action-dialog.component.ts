import {
	ChangeDetectionStrategy,
	Component,
	computed,
	ElementRef,
	inject,
	Input,
	signal,
	viewChild
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbDialogService, NbInputModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { Attempt } from '../../common/attempt';
import { typedAmount } from '../../common/decimal';
import { ReturnsFormatService } from '../../services/returns-format.service';
import { ReturnsInactiveDirective } from './returns-inactive.directive';
import { ReturnsProblemComponent } from './returns-problem.component';

/** What was entered: the text (a reason or a note) and the amount, each empty when the question asks for none. */
export interface IReturnsAnswer {
	text: string;
	amount: string;
}

/** What a question says about the record as it is now. */
export interface ICurrentWords {
	messageKey?: string;
	params?: Record<string, unknown>;
	/** The text on record that the entered one takes the place of. */
	replaces?: string | null;
}

/** What a change asks before it is made. */
export interface IReturnsQuestion<T> {
	titleKey: string;
	messageKey: string;
	params?: Record<string, unknown>;
	confirmKey: string;
	/** A change that cannot be taken back. */
	danger?: boolean;
	/** The money the change gives back; the change is not made without an amount. */
	amount?: { labelKey: string; currency: string; value?: string };
	/** A reason or a note. One that is required has its own words for when it is missing. */
	text?: { labelKey: string; maxLength: number; requiredKey?: string };
	/** The words that name something of the record: it may change on the page behind while the question is open. */
	current?: () => ICurrentWords;
	/** Makes the change; the dialog stays open, with what was typed, until it is made. */
	submit: (answer: IReturnsAnswer) => Observable<T>;
	/** The change is made. */
	done: (answer: T) => void;
	/** The API refused it, which mostly means that the page behind the dialog is out of date. */
	refused?: (error: unknown) => void;
}

/**
 * Asks before a change and makes it: approve, reject, refund, cancel or close. A refusal is shown in the dialog, which
 * keeps what was typed; it closes once the change is made.
 */
@Component({
	selector: 'ngx-returns-action-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		ReturnsInactiveDirective,
		ReturnsProblemComponent,
		TranslatePipe
	],
	templateUrl: './returns-action-dialog.component.html',
	styleUrl: './returns-dialog.scss'
})
export class ReturnsActionDialogComponent {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<ReturnsActionDialogComponent>;
	private readonly format = inject(ReturnsFormatService);
	private readonly amountField = viewChild<ElementRef<HTMLInputElement>>('amountField');
	private readonly textField = viewChild<ElementRef<HTMLTextAreaElement>>('textField');

	@Input() set question(question: IReturnsQuestion<unknown>) {
		this.asked = question;
		this.amount.set(question.amount?.value ?? '');
	}
	get question(): IReturnsQuestion<unknown> {
		return this.asked;
	}
	private asked!: IReturnsQuestion<unknown>;

	protected readonly amount = signal('');
	protected readonly text = signal('');
	/** Nothing is called missing before the person tried to go on without it. */
	protected readonly tried = signal(false);
	protected readonly attempt = new Attempt<IReturnsAnswer, unknown>({
		submit: (answer) => this.asked.submit(answer),
		done: (made) => {
			this.asked.done(made);
			this.ref.close();
		},
		refused: (error) => this.asked.refused?.(error),
		closed: this.ref.onClose
	});

	protected readonly words = computed<ICurrentWords>(() => {
		const { messageKey, params, current } = this.asked;
		return { messageKey, params, ...current?.() };
	});
	private readonly exactAmount = computed(() => typedAmount(this.amount(), this.asked.amount?.currency ?? 'USD'));
	protected readonly amountMissing = computed(() => this.tried() && !!this.asked.amount && !this.exactAmount());
	protected readonly textMissing = computed(
		() => this.tried() && !!this.asked.text?.requiredKey && !this.text().trim()
	);

	/** The amount as it will be paid, so that a slip of the decimal point is seen before it costs anything. */
	protected amountInWords(): string {
		const amount = this.exactAmount();
		return amount ? this.format.money(amount, this.asked.amount?.currency ?? '') : '';
	}

	protected confirm(): void {
		if (this.attempt.inactive()) return;
		const unanswered = this.attempt.unanswered();
		if (unanswered) {
			this.attempt.send(unanswered);
			return;
		}
		this.tried.set(true);
		if (this.amountMissing()) {
			this.amountField()?.nativeElement.focus();
			return;
		}
		if (this.textMissing()) {
			this.textField()?.nativeElement.focus();
			return;
		}
		this.attempt.send({ text: this.text().trim(), amount: this.exactAmount() ?? '' });
	}

	protected cancel(): void {
		this.ref.close();
	}
}

/** Asks the question. A click beside the dialog does not close it, so a reason half typed is not lost. */
export function askReturns<T>(dialogs: NbDialogService, question: IReturnsQuestion<T>): void {
	dialogs.open(ReturnsActionDialogComponent, {
		context: { question: question as IReturnsQuestion<unknown> },
		closeOnBackdropClick: false
	});
}
