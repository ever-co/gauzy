import { LastViewStorage } from './last-view';

/** Where the Sprint tab keeps the columns a person hides, by person and organization. */
const PREFIX = 'gauzy_sprint_board_hidden_columns';

export interface SprintBoardColumnsScope {
	userId?: string | null;
	organizationId?: string | null;
	/** [GARD] The board: Sprint (the default, its key as before) or Moje zadania, each keeping its own columns. */
	board?: 'sprint' | 'mine';
}

export function sprintBoardColumnsKey(scope: SprintBoardColumnsScope): string | null {
	if (!scope.userId || !scope.organizationId) return null;
	const key = `${PREFIX}_${scope.userId}_${scope.organizationId}`;
	return scope.board === 'mine' ? `${key}_mine` : key;
}

/**
 * The columns the person hides on the Sprint tab (the tab has no saved view to keep them, so the browser does), or
 * none when nothing is stored or what is stored is not a list of ids.
 */
export function readSprintBoardHidden(storage: LastViewStorage | null, scope: SprintBoardColumnsScope): string[] {
	const key = sprintBoardColumnsKey(scope);
	if (!storage || !key) return [];
	try {
		const value = JSON.parse(storage.getItem(key) || '[]');
		return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))] : [];
	} catch {
		return [];
	}
}

/** Keeps the hidden columns; an empty list forgets them. */
export function writeSprintBoardHidden(
	storage: LastViewStorage | null,
	scope: SprintBoardColumnsScope,
	ids: readonly string[]
): void {
	const key = sprintBoardColumnsKey(scope);
	if (!storage || !key) return;
	try {
		if (ids.length) storage.setItem(key, JSON.stringify([...new Set(ids)]));
		else storage.removeItem(key);
	} catch {
		// A full or refused storage: the columns show again next time.
	}
}
