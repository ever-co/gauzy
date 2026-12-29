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
import {
	NbButtonModule,
	NbCardModule,
	NbDialogRef,
	NbDialogService,
	NbInputModule,
	NbRadioModule
} from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import type { QuestionParams } from '../../common/questions';
import { SubscriptionInactiveDirective } from './subscription-inactive.directive';
import { SubscriptionProblemComponent } from './subscription-problem.component';

/** What was entered: the text, the day (`2026-12-28`) and the choice, each empty when the question asks for none. */
export interface IAnswer {
	text: string;
	day: string;
	choice: string;
}

/** What a change asks before it is made. */
export interface IQuestion<T> {
	titleKey: string;
	messageKey: string;
	params?: QuestionParams;
	confirmKey: string;
	/** A change that cannot be taken back. */
	danger?: boolean;
	/** One of a few ways to make the change. */
	choice?: { labelKey: string; value: string; options: { value: string; labelKey: string }[] };
	/** A day, which may be left empty unless it has words for when it is missing. */
	day?: { labelKey: string; value?: string; min?: string; max?: string };
	/** A reason or a note. One that is required has its own words for when it is missing. */
	text?: { labelKey: string; maxLength: number; requiredKey?: string };
	/** Makes the change; the dialog stays open, with what was typed, until it is made. */
	submit: (answer: IAnswer) => Observable<T>;
	/** The change is made. */
	done: (answer: T) => void;
	/** The API refused it, which mostly means that the page behind the dialog is out of date. */
	refused?: (error: unknown) => void;
}

/**
 * Asks before a change and makes it: pause, cancel, mark paid, waive and the like. A refusal is shown in the dialog,
 * which keeps what was typed; it closes once the change is made.
 */
@Component({
	selector: 'ngx-subscription-action-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbRadioModule,
		SubscriptionInactiveDirective,
		SubscriptionProblemComponent,
		TranslatePipe
	],
	// The dialog of the app would close on Escape also while the answer is awaited.
	host: { '(document:keyup.escape)': 'cancel()' },
	templateUrl: './subscription-action-dialog.component.html',
	styleUrl: './subscription-dialog.scss'
})
export class SubscriptionActionDialogComponent {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<SubscriptionActionDialogComponent>;
	private readonly dayField = viewChild<ElementRef<HTMLInputElement>>('dayField');
	private readonly textField = viewChild<ElementRef<HTMLTextAreaElement>>('textField');

	@Input() set question(question: IQuestion<unknown>) {
		this.asked = question;
		this.choice.set(question.choice?.value ?? '');
		this.day.set(question.day?.value ?? '');
	}
	get question(): IQuestion<unknown> {
		return this.asked;
	}
	private asked!: IQuestion<unknown>;

	protected readonly params = computed(() => {
		const { params } = this.asked;
		return typeof params === 'function' ? params() : params;
	});
	protected readonly choice = signal('');
	protected readonly day = signal('');
	protected readonly text = signal('');
	/** Nothing is called missing before the person tried to go on without it. */
	protected readonly tried = signal(false);
	protected readonly saving = signal(false);
	protected readonly problem = signal<unknown>(null);

	/** A date field does not keep a day outside its bounds from being typed. */
	protected readonly dayWrong = computed(() => {
		const { min, max } = this.asked.day ?? {};
		const day = this.day();
		return this.tried() && !!day && ((!!min && day < min) || (!!max && day > max));
	});
	protected readonly textMissing = computed(
		() => this.tried() && !!this.asked.text?.requiredKey && !this.text().trim()
	);

	protected confirm(): void {
		if (this.saving()) return;
		this.tried.set(true);
		if (this.dayWrong()) {
			this.dayField()?.nativeElement.focus();
			return;
		}
		if (this.textMissing()) {
			this.textField()?.nativeElement.focus();
			return;
		}
		this.saving.set(true);
		this.problem.set(null);
		this.asked.submit({ text: this.text().trim(), day: this.day(), choice: this.choice() }).subscribe({
			next: (answer) => {
				this.asked.done(answer);
				this.ref.close();
			},
			error: (error: unknown) => {
				this.saving.set(false);
				this.problem.set(error);
				this.asked.refused?.(error);
			}
		});
	}

	/** Not before the change is answered: a failure must be seen, and nothing else be started meanwhile. */
	protected cancel(): void {
		if (!this.saving()) this.ref.close();
	}
}

/** Asks the question. A click beside the dialog does not close it, so a reason half typed is not lost. */
export function askBefore<T>(dialogs: NbDialogService, question: IQuestion<T>): void {
	dialogs.open(SubscriptionActionDialogComponent, {
		context: { question: question as IQuestion<unknown> },
		closeOnBackdropClick: false,
		closeOnEsc: false
	});
}
