import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { NbIconModule } from '@nebular/theme';
import { ClientSelectorModule } from '../client-selector/client-selector.module';
import { NoteModule } from '../note/note.module';
import { ProjectSelectorModule } from '../project-selector/project-selector.module';
import { TaskSelectorModule } from '../task-selector/task-selector.module';
import { TeamSelectorModule } from '../team-selector/team-selector.module';
import { TimeTrackerFormComponent } from './time-tracker-form.component';

// The timer's store and query, and the selectors' stores, queries and services, are provided in the root injector,
// once. Listed in `providers` here, they would be made again for each lazy module that imports this one, which would
// then not see the timer's selection.
@NgModule({
    exports: [TimeTrackerFormComponent],
    imports: [
        CommonModule,
        TeamSelectorModule,
        TaskSelectorModule,
        ProjectSelectorModule,
        ClientSelectorModule,
        NoteModule,
        NbIconModule,
        TimeTrackerFormComponent
    ]
})
export class TimeTrackerFormModule {}
