import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { TaskSelectorComponent } from './task-selector.component';

// Its stores, queries and services are provided in the root injector, once. Listed in `providers` here, they would be
// made again for each lazy module that imports this one, which would then not see the timer's selection.
@NgModule({
    exports: [TaskSelectorComponent],
    imports: [CommonModule, TaskSelectorComponent]
})
export class TaskSelectorModule {}
