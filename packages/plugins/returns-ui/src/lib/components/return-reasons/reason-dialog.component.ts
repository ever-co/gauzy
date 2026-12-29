import {
	ChangeDetectionStrategy,
	Component,
	computed,
	ElementRef,
	inject,
	Input,
	OnInit,
	signal,
	viewChild
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NbButtonModule, NbCardModule, NbDialogRef, NbInputModule, NbSelectModule } from '@nebular/theme';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { ID } from '@gauzy/contracts';
import type { IReturnReason } from '../../models/returns.model';
import { NOTE_MAX_LENGTH, REASON_CODE_MAX_LENGTH, REASON_LABEL_MAX_LENGTH } from '../../returns-ui.constants';
import { ReturnsApiService } from '../../services/returns-api.service';
import { ReturnsInactiveDirective } from '../shared/returns-inactive.directive';
import { ReturnsProblemComponent } from '../shared/returns-problem.component';

/**
 * Adds a return reason or changes its words. The code is given once: returns are reported by it, so the API never
 * changes it, and the dialog shows it as text when a reason is edited.
 */
@Component({
	selector: 'ngx-reason-dialog',
	changeDetection: ChangeDetectionStrategy.OnPush,
	imports: [
		FormsModule,
		NbButtonModule,
		NbCardModule,
		NbInputModule,
		NbSelectModule,
		ReturnsInactiveDirective,
		ReturnsProblemComponent,
		TranslatePipe
	],
	templateUrl: './reason-dialog.component.html',
	styleUrl: '../shared/returns-dialog.scss'
})
export class ReasonDialogComponent implements OnInit {
	private readonly ref = inject(NbDialogRef) as NbDialogRef<ReasonDialogComponent>;
	private readonly api = inject(ReturnsApiService);
	private readonly labelField = viewChild<ElementRef<HTMLInputElement>>('labelField');
	private readonly codeField = viewChild<ElementRef<HTMLInputElement>>('codeField');

	/** The reason to change; nothing when one is added. */
	@Input() reason: IReturnReason | null = null;
	/** The reasons a new one can be a variant of. A variant has no variants of its own. */
	@Input() parents: IReturnReason[] = [];
	@Input() done!: (label: string) => void;

	protected readonly codeMaxLength = REASON_CODE_MAX_LENGTH;
	protected readonly labelMaxLength = REASON_LABEL_MAX_LENGTH;
	protected readonly descriptionMaxLength = NOTE_MAX_LENGTH;

	protected readonly label = signal('');
	protected readonly code = signal('');
	protected readonly description = signal('');
	/** Empty for a reason that stands on its own. */
	protected readonly parentId = signal<ID>('');
	protected readonly tried = signal(false);
	protected readonly saving = signal(false);
	protected readonly problem = signal<unknown>(null);

	protected readonly labelMissing = computed(() => this.tried() && !this.label().trim());
	protected readonly codeMissing = computed(() => this.tried() && !this.reason && !this.code().trim());

	ngOnInit(): void {
		this.label.set(this.reason?.label ?? '');
		this.description.set(this.reason?.description ?? '');
	}

	protected confirm(): void {
		if (this.saving()) return;
		this.tried.set(true);
		if (this.labelMissing()) {
			this.labelField()?.nativeElement.focus();
			return;
		}
		if (this.codeMissing()) {
			this.codeField()?.nativeElement.focus();
			return;
		}
		this.saving.set(true);
		this.problem.set(null);
		const label = this.label().trim();
		this.save(label, this.description().trim()).subscribe({
			next: () => {
				this.done(label);
				this.ref.close();
			},
			error: (error: unknown) => {
				this.saving.set(false);
				this.problem.set(error);
			}
		});
	}

	protected cancel(): void {
		this.ref.close();
	}

	private save(label: string, description: string): Observable<IReturnReason> {
		if (this.reason) return this.api.updateReason(this.reason.id, { label, description });
		return this.api.createReason({ code: this.code().trim(), label, description, parentId: this.parentId() });
	}
}
