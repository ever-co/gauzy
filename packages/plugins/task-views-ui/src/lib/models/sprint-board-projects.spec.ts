import { ITask } from '@gauzy/contracts';
import { boardOf } from './board';
import { NO_PROJECT, pickedProjects, projectKeyOf, projectsOfTasks, tasksOfProjects } from './sprint-board-projects';

/**
 * [GARD] The sprint board shows the organization's sprint: tasks of every project, each named by its project on its
 * card, and a filter that keeps the board to one project or to several (to all of them by default).
 */
const task = (id: string, project: { id: string; name: string } | null): ITask =>
	({ id, title: id, projectId: project?.id ?? null, project, status: 'open', members: [] }) as unknown as ITask;

const URBANISCI = { id: 'project-urbanisci', name: 'Urbaniści' };
const GEODEZJA = { id: 'project-geodezja', name: 'Geodezja' };
const TASKS_PROJECT = { id: 'project-tasks', name: 'Urbanistyka tasks' };
const TASKS = [
	task('mpzp', URBANISCI),
	task('wypis', URBANISCI),
	task('pomiar', GEODEZJA),
	task('sprzet', TASKS_PROJECT),
	task('telefon', null)
];

describe('projectsOfTasks: the projects the filter offers', () => {
	it("lists the projects of the sprint's tasks by name, with their counts, the tasks without a project last", () => {
		expect(projectsOfTasks(TASKS)).toEqual([
			{ id: 'project-geodezja', name: 'Geodezja', count: 1 },
			// Polish order: "s" comes before "ś".
			{ id: 'project-tasks', name: 'Urbanistyka tasks', count: 1 },
			{ id: 'project-urbanisci', name: 'Urbaniści', count: 2 },
			{ id: NO_PROJECT, name: '', count: 1 }
		]);
	});

	it('offers nothing for an empty sprint', () => {
		expect(projectsOfTasks([])).toEqual([]);
	});

	it("files a task by its project's row when the task carries no project id", () => {
		expect(projectKeyOf({ project: { id: 'project-geodezja' } } as ITask)).toBe('project-geodezja');
		expect(projectKeyOf({ projectId: null } as ITask)).toBe(NO_PROJECT);
	});
});

describe('tasksOfProjects: the tasks the board shows', () => {
	const ids = (tasks: ITask[]) => tasks.map((it) => it.id);

	it('shows the tasks of every project when no project is picked: the default', () => {
		expect(ids(tasksOfProjects(TASKS, []))).toEqual(['mpzp', 'wypis', 'pomiar', 'sprzet', 'telefon']);
	});

	it('keeps to one picked project', () => {
		expect(ids(tasksOfProjects(TASKS, ['project-urbanisci']))).toEqual(['mpzp', 'wypis']);
	});

	it('keeps to several picked projects', () => {
		expect(ids(tasksOfProjects(TASKS, ['project-geodezja', 'project-tasks']))).toEqual(['pomiar', 'sprzet']);
	});

	it('keeps to the tasks without a project, alone or beside a project', () => {
		expect(ids(tasksOfProjects(TASKS, [NO_PROJECT]))).toEqual(['telefon']);
		expect(ids(tasksOfProjects(TASKS, [NO_PROJECT, 'project-geodezja']))).toEqual(['pomiar', 'telefon']);
	});
});

describe('pickedProjects: a pick carried to another sprint', () => {
	it('keeps the picked projects the sprint has tasks in, and drops the others', () => {
		const projects = projectsOfTasks(TASKS);

		expect(pickedProjects(['project-urbanisci', 'project-gone'], projects)).toEqual(['project-urbanisci']);
	});

	it('filters nothing when none of the picked projects is in the sprint, so the board is not left empty', () => {
		const projects = projectsOfTasks([task('pomiar', GEODEZJA)]);

		const picked = pickedProjects(['project-urbanisci'], projects);

		expect(picked).toEqual([]);
		expect(tasksOfProjects([task('pomiar', GEODEZJA)], picked)).toHaveLength(1);
	});
});

describe("the sprint board's cards", () => {
	it('name the project of each task, for tasks of two projects in one sprint', () => {
		const { cards } = boardOf(
			[task('mpzp', URBANISCI), task('pomiar', GEODEZJA)],
			'status',
			[{ id: 'open', label: 'Open', value: 'open', order: 0, color: null }],
			null
		);

		expect(cards.map((card) => card.project).sort()).toEqual(['Geodezja', 'Urbaniści']);
	});
});
