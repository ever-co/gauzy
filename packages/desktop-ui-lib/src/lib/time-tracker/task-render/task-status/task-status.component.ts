import {
	afterNextRender,
	Component,
	ElementRef,
	EventEmitter,
	inject,
	Injector,
	OnInit,
	ChangeDetectionStrategy,
	ViewChild
} from '@angular/core';
import { ITaskRender, TaskRenderComponent } from '../task-render.component';
import { ITaskStatus, TaskStatusEnum } from '@gauzy/contracts';
import { Store } from '../../../services';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TaskBadgeViewComponent } from '../task-badge-view/task-badge-view.component';
import { NbPopoverDirective, NbPopoverModule } from '@nebular/theme';
import { TaskBadgeDefaultComponent } from '../task-badge-default/task-badge-default.component';
import { AsyncPipe, TitleCasePipe } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';
import { ReplacePipe } from '../../pipes/replace.pipe';

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'gauzy-task-status',
    templateUrl: './task-status.component.html',
    styleUrls: ['./task-status.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    imports: [TaskBadgeViewComponent, NbPopoverModule, TaskBadgeDefaultComponent, AsyncPipe, TitleCasePipe, TranslatePipe, ReplacePipe]
})
export class TaskStatusComponent extends TaskRenderComponent implements OnInit {
	public statuses$: Observable<ITaskStatus[]>;
	public updated: EventEmitter<ITaskStatus>;
	public isMenuShown = false;

	private readonly injector = inject(Injector);
	@ViewChild(NbPopoverDirective)
	private readonly popover: NbPopoverDirective;
	@ViewChild('control', { read: ElementRef })
	private readonly control: ElementRef<HTMLElement>;
	@ViewChild('menu')
	private readonly menu: ElementRef<HTMLElement>;

	constructor(private readonly store: Store) {
		super();
		this.updated = new EventEmitter<ITaskStatus>();
	}

	public get taskStatus$(): Observable<ITaskStatus> {
		return this.task$.pipe(
			map((task: ITaskRender) => task?.taskStatus),
			untilDestroyed(this)
		);
	}

	public get status$(): Observable<string> {
		return this.task$.pipe(
			map((task: ITaskRender) => String(task?.status)),
			untilDestroyed(this)
		);
	}

	public updateStatus(taskStatus: ITaskStatus) {
		this.rowData = {
			...this.task,
			status: taskStatus.name as TaskStatusEnum,
			taskStatus,
		};
		this.updated.emit(taskStatus);
	}

	public ngOnInit(): void {
		this.statuses$ = this.store.statuses$;
	}

	/** The name of the task's status, for screen readers. */
	public get statusName(): string {
		return this.task?.taskStatus?.name ?? this.task?.status ?? '';
	}

	/** Opens the menu for the keyboard, on its first status. The mouse has it open already, by being over the control. */
	public openMenu({ detail: mouseClicks }: MouseEvent): void {
		if (mouseClicks) {
			return;
		}
		this.popover.show();
		afterNextRender(() => (this.menuItems[0] ?? this.menu?.nativeElement)?.focus(), { injector: this.injector });
	}

	public onMenuKeydown(event: KeyboardEvent): void {
		const items = this.menuItems;
		const index = items.indexOf(event.target as HTMLElement);
		switch (event.key) {
			case 'ArrowDown':
				items[(index + 1) % items.length]?.focus();
				break;
			case 'ArrowUp':
				items[(index - 1 + items.length) % items.length]?.focus();
				break;
			case 'Home':
				items[0]?.focus();
				break;
			case 'End':
				items[items.length - 1]?.focus();
				break;
			case 'Enter':
			case ' ':
				items[index]?.click();
				// The control may be another element for the new status: the keyboard goes on from the task's row
				this.closeMenu(this.control.nativeElement.closest('tr'));
				break;
			case 'Escape':
			case 'Tab':
				this.closeMenu();
				break;
			default:
				return;
		}
		event.preventDefault();
	}

	/** The keyboard left the menu. */
	public onMenuBlur({ relatedTarget }: FocusEvent): void {
		if (!this.menu?.nativeElement.contains(relatedTarget as Node)) {
			this.popover.hide();
		}
	}

	private closeMenu(focusOn: HTMLElement = this.control.nativeElement): void {
		focusOn?.focus();
		this.popover.hide();
	}

	private get menuItems(): HTMLElement[] {
		return Array.from(this.menu?.nativeElement.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
	}
}
