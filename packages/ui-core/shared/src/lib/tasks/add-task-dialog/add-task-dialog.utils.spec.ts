import type { IOrganizationProject } from '@gauzy/contracts';
import { isListOpen, isProjectOfClient, ListedSprint, openSprints } from './add-task-dialog.utils';

const ACME = 'client-acme';
const GLOBEX = 'client-globex';

const project = (organizationContactId?: string | null): Partial<IOrganizationProject> => ({
	id: 'project-1',
	name: 'Website',
	organizationContactId
});

describe('isProjectOfClient — narrowing the Add task dialog to a client', () => {
	it.each([
		['no client is picked', null],
		['the client is cleared', undefined],
		['the client is an empty string', '']
	])('keeps any project when %s', (_case, client) => {
		expect(isProjectOfClient(project(GLOBEX), client)).toBe(true);
		expect(isProjectOfClient(project(null), client)).toBe(true);
	});

	it('keeps a project of the picked client', () => {
		expect(isProjectOfClient(project(ACME), ACME)).toBe(true);
	});

	it('drops a project of another client', () => {
		expect(isProjectOfClient(project(GLOBEX), ACME)).toBe(false);
	});

	it('drops a project of no client, which the narrowed list no longer shows', () => {
		expect(isProjectOfClient(project(null), ACME)).toBe(false);
		expect(isProjectOfClient(project(undefined), ACME)).toBe(false);
	});

	it('reads the client off the loaded relation when the row carries no id', () => {
		const withRelation = { organizationContact: { id: ACME } } as unknown as Partial<IOrganizationProject>;

		expect(isProjectOfClient(withRelation, ACME)).toBe(true);
		expect(isProjectOfClient(withRelation, GLOBEX)).toBe(false);
	});

	it('has nothing to drop while no project is selected', () => {
		expect(isProjectOfClient(null, ACME)).toBe(true);
		expect(isProjectOfClient(undefined, ACME)).toBe(true);
	});
});

describe('openSprints — the sprints a new task can go in', () => {
	const NOW = new Date('2026-12-15T12:00:00Z').getTime();
	const sprint = (name: string, startDate: string | null, endDate: string | null, status?: string) =>
		({ id: name, name, startDate, endDate, status }) as unknown as ListedSprint;

	it('keeps the running and upcoming sprints, earliest first', () => {
		const sprints = [
			sprint('Next', '2026-12-22', '2026-12-29'),
			sprint('Now', '2026-12-08', '2026-12-19'),
			sprint('Ended', '2026-11-01', '2026-11-14')
		];
		expect(openSprints(sprints, NOW).map((it) => it.name)).toEqual(['Now', 'Next']);
	});

	it('leaves out a sprint marked completed, even before its end', () => {
		expect(openSprints([sprint('Closed early', '2026-12-08', '2026-12-19', 'completed')], NOW)).toEqual([]);
	});

	it('judges by the dates, not a stale status: an ended sprint still marked active is left out', () => {
		expect(openSprints([sprint('Sprint 50', '2026-12-01', '2026-12-14T11:00:00Z', 'active')], NOW)).toEqual([]);
	});

	it('keeps a sprint without an end date, which has not ended', () => {
		expect(openSprints([sprint('Open-ended', '2026-12-01', null)], NOW).map((it) => it.name)).toEqual([
			'Open-ended'
		]);
	});
});

describe('isListOpen — Escape belongs to an open list', () => {
	const page = (html: string) => {
		const root = document.createElement('div');
		root.innerHTML = html;
		return root;
	};

	it.each([
		['an ng-select panel', '<div class="cdk-overlay-pane"><div class="ng-dropdown-panel"></div></div>'],
		["nb-select's options", '<nb-option-list></nb-option-list>'],
		['the due date calendar', '<nb-datepicker-container></nb-datepicker-container>']
	])('sees %s open', (_case, html) => {
		expect(isListOpen(page(html))).toBe(true);
	});

	it('sees none open on a page of closed fields', () => {
		expect(isListOpen(page('<ng-select></ng-select><nb-select></nb-select>'))).toBe(false);
	});
});
