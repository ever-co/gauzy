import { createNgModule, Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TaskCacheService } from '../../services/task-cache.service';
import { TaskSelectorStore } from '../../shared/features/task-selector/+state/task-selector.store';
import { TimeTrackerQuery } from '../+state/time-tracker.query';
import { TaskTableModule } from './task-table.module';

describe('TaskTableModule', () => {
	it("reads the timer's task cache and selection, not copies of its own", () => {
		const root = TestBed.inject(Injector);
		const table = createNgModule(TaskTableModule, root).injector;

		expect(table.get(TaskCacheService, null, { self: true })).toBeNull();
		expect(table.get(TaskCacheService)).toBe(root.get(TaskCacheService));
		expect(table.get(TaskSelectorStore)).toBe(root.get(TaskSelectorStore));
		expect(table.get(TimeTrackerQuery)).toBe(root.get(TimeTrackerQuery));
	});
});
