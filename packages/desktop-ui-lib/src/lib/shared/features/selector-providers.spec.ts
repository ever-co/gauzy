import { createNgModule, Injector, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TimeTrackerQuery } from '../../time-tracker/+state/time-tracker.query';
import { TimeTrackerStore } from '../../time-tracker/+state/time-tracker.store';
import { ClientSelectorQuery } from './client-selector/+state/client-selector.query';
import { ClientSelectorService } from './client-selector/+state/client-selector.service';
import { ClientSelectorStore } from './client-selector/+state/client-selector.store';
import { ClientSelectorModule } from './client-selector/client-selector.module';
import { NoteSelectorQuery } from './note/+state/note-selector.query';
import { NoteSelectorStore } from './note/+state/note-selector.store';
import { NoteService } from './note/+state/note.service';
import { NoteModule } from './note/note.module';
import { ProjectSelectorQuery } from './project-selector/+state/project-selector.query';
import { ProjectSelectorService } from './project-selector/+state/project-selector.service';
import { ProjectSelectorStore } from './project-selector/+state/project-selector.store';
import { ProjectSelectorModule } from './project-selector/project-selector.module';
import { TaskSelectorQuery } from './task-selector/+state/task-selector.query';
import { TaskSelectorService } from './task-selector/+state/task-selector.service';
import { TaskSelectorStore } from './task-selector/+state/task-selector.store';
import { TaskSelectorModule } from './task-selector/task-selector.module';
import { TeamSelectorQuery } from './team-selector/+state/team-selector.query';
import { TeamSelectorService } from './team-selector/+state/team-selector.service';
import { TeamSelectorStore } from './team-selector/+state/team-selector.store';
import { TeamSelectorModule } from './team-selector/team-selector.module';
import { TimeTrackerFormModule } from './time-tracker-form/time-tracker-form.module';

/**
 * The selectors' stores, queries and services, and the timer's store and query, are provided once, in the root
 * injector. A module that lists one of them again in its providers gives each lazy module that imports it a copy of
 * its own: the task table, loaded lazily, then reads a project and task selection the timer never wrote.
 */
describe('Desktop selector modules', () => {
	const SHARED: Type<unknown>[] = [
		ClientSelectorStore,
		ClientSelectorQuery,
		ClientSelectorService,
		ProjectSelectorStore,
		ProjectSelectorQuery,
		ProjectSelectorService,
		TaskSelectorStore,
		TaskSelectorQuery,
		TaskSelectorService,
		TeamSelectorStore,
		TeamSelectorQuery,
		TeamSelectorService,
		NoteSelectorStore,
		NoteSelectorQuery,
		NoteService,
		TimeTrackerStore,
		TimeTrackerQuery
	];

	it.each(
		[
			ClientSelectorModule,
			NoteModule,
			ProjectSelectorModule,
			TaskSelectorModule,
			TeamSelectorModule,
			TimeTrackerFormModule
		].map((module) => [module.name, module])
	)('%s, loaded lazily, makes none of them again', (_, module) => {
		const root = TestBed.inject(Injector);
		const lazy = createNgModule(module as Type<unknown>, root).injector;

		// Asked of the lazy module's own injector alone: it holds none of them
		const own = SHARED.filter((token) => lazy.get(token, null, { self: true }) !== null).map(({ name }) => name);
		expect(own).toEqual([]);
	});

	it("gives a lazy module the timer's selection of a task", () => {
		const root = TestBed.inject(Injector);
		const lazy = createNgModule(TaskSelectorModule, root).injector;

		expect(lazy.get(TaskSelectorStore)).toBe(root.get(TaskSelectorStore));
		expect(lazy.get(TimeTrackerQuery)).toBe(root.get(TimeTrackerQuery));
	});
});
