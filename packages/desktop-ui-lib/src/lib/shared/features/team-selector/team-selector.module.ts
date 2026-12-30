import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { TeamSelectorComponent } from './team-selector.component';

// Its stores, queries and services are provided in the root injector, once. Listed in `providers` here, they would be
// made again for each lazy module that imports this one, which would then not see the timer's selection.
@NgModule({
    exports: [TeamSelectorComponent],
    imports: [CommonModule, TeamSelectorComponent]
})
export class TeamSelectorModule {}
