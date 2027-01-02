import { AsyncPipe } from '@angular/common';
import { Component, ElementRef, EventEmitter, inject, Input, ChangeDetectionStrategy } from '@angular/core';
import { TaskStatusEnum } from '@gauzy/contracts';
import { NbIconModule } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslatePipe } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { DurationFormatPipe } from '../../pipes/duration-format.pipe';
import { ITaskRender } from '../task-render.component';
import { TaskEstimateInputComponent } from './task-estimate-input/task-estimate-input.component';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'gauzy-task-estimate',
	templateUrl: './task-estimate.component.html',
	styleUrls: ['./task-estimate.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	imports: [NbIconModule, TaskEstimateInputComponent, AsyncPipe, TranslatePipe, DurationFormatPipe]
})
export class TaskEstimateComponent {
	public isEdit = false;
	public edited: EventEmitter<number>;
	@Input()
	public task$: Observable<ITaskRender>;
	private readonly elementRef: ElementRef<HTMLElement> = inject(ElementRef);

	constructor() {
		this.edited = new EventEmitter<number>();
	}

	public get estimate$(): Observable<number> {
		return this.task$.pipe(
			map((task: ITaskRender) => task?.estimate),
			untilDestroyed(this)
		);
	}

	public get isEditDisabled$(): Observable<boolean> {
		return this.task$.pipe(
			map((task: ITaskRender) => task?.status === TaskStatusEnum.COMPLETED),
			untilDestroyed(this)
		);
	}

	public update(event: number): void {
		// The inputs go away: the keyboard goes on from the task's row
		this.elementRef.nativeElement.closest('tr')?.focus({ preventScroll: true });
		this.isEdit = false;
		if (isNaN(Number(event))) return;
		this.edited.emit(event);
	}
}
