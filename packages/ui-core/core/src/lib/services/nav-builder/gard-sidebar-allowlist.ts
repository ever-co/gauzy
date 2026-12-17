import { NavMenuSectionItem } from './nav-builder-types';

/**
 * GARD — LISTA POZYCJI WIDOCZNYCH W LEWYM MENU (krok po kroku)
 * =============================================================
 * Lewe menu (pasek boczny) pokazuje TYLKO pozycje, których `id` jest na liście poniżej.
 * Nic nie jest usuwane: wszystkie strony i trasy działają dalej (można je otworzyć adresem),
 * chowane są wyłącznie wpisy w menu. Ustawienia, profil i wylogowanie w nagłówku zostają.
 *
 * Jak odsłonić kolejną zakładkę:
 *   1. Odkomentuj (usuń `// `) jej linię poniżej albo dopisz jej `id`.
 *   2. Przebuduj webapp i odśwież stronę.
 *
 * Zasady:
 *   - Pozycja nadrzędna (np. 'tasks' = „Zadania”) jest widoczna, gdy jest na liście; pod nią widać
 *     tylko te pod-pozycje, które też są na liście.
 *   - Gdy pozycji nadrzędnej NIE ma na liście, a jej pod-pozycja jest — pod-pozycja wychodzi
 *     na górny poziom menu (tak teraz jest ze „Sprintem”: stoi sam, bez „Zadań”).
 *     Po dopisaniu 'tasks' Sprint wraca pod „Zadania”.
 *   - Uprawnienia i włączone funkcje nadal obowiązują: pozycja z listy, do której ktoś nie ma
 *     prawa (albo której API nie udostępnia), i tak się nie pokaże.
 *   - Gwiazdka na końcu = wszystkie pozycje o tym początku `id`, np. 'time-activity-*' (raporty mają w `id`
 *     doklejony identyfikator organizacji, więc wpisuje się je z gwiazdką).
 *   - `null` zamiast listy = filtr wyłączony, pełne oryginalne menu Gauzy.
 *
 * Pełne drzewo menu z opisami: C:\Users\Bartosz\Mostek\notatki\2026-12-16_gauzy_web_zakladki.md
 */
export const GARD_SIDEBAR_ALLOWED_IDS: readonly string[] | null = [
	'tasks', // Zadania (grupa): Planowane zadania, Moje zadania, Sprint, Harmonogram (Gantt)
	'tasks-planning', // Zadania → Planowane zadania (nieprzypisane + sprinty, przeciąganie zadań i osób; /pages/task-planning) — 17.12
	'tasks-my-board', // Zadania → Moje zadania (tablica jak w Sprincie: osoba, projekt, sprint; /pages/task-my)
	// 'tasks-my-tasks', // Zadania → Moje zadania (stara tabela Gauzy /pages/tasks/me) — 16.12 zastąpiona tablicą
	// 'tasks-team', // Zadania → Zadania zespołu — 16.12 schowane (Mestwin: „zostaw tylko moje zadania”)
	'tasks-sprint', // Zadania → Sprint (tablica bieżącego sprintu, /pages/task-sprint)
	'tasks-gantt', // Zadania → Harmonogram (Gantt): zadania sprintów jako paski na kalendarzu (/pages/task-gantt) — 17.12
	'time-ledger', // Ewidencja czasu (karta czasu, oś dnia, raporty; kwoty w zł tylko kierownik; /pages/time-ledger) — 17.12
	'projects-portfolio', // Projekty: portfel projektów — karty, lista, oś czasu, panel projektu (/pages/projects-portfolio) — 17.12
	// 'organization-projects', // Projekty (stara tabela Gauzy /pages/organization/projects) — 17.12 zastąpiona portfelem, działa adresem
	// 16.12 schowane (jedna firma i jeden zespół na obszar): strona /pages/organization/overview dalej działa adresem
	// 'organization-gard', // Organizacja (GARD): organizacja → zespoły → członkowie i zadania; projekty z członkami (/pages/organization/overview)

	// --- kolejne do odsłonięcia (proponowana kolejność, patrz notatka) ---
	// 'tasks-views', //             Zadania → Widoki
	// 'tasks-overview', //          Zadania → Przegląd zadań
	// 'tasks-dashboard', //         Zadania → Pulpit zadań
	// 'organization', //            Organizacja (grupa)
	// 'organization-teams', //      Organizacja → Zespoły
	// 'employees', //               Pracownicy (grupa)
	// 'employees-timesheets', //    Pracownicy → Karty czasu pracy
	// 'employees-time-activity', // Pracownicy → Czas i aktywność
	// 'employees-time-off', //      Pracownicy → Urlopy
	// 'employees-manage', //        Pracownicy → Zarządzaj
	// 'reports', //                 Raporty (grupa)
	// 'reports-all', //             Raporty → Wszystkie raporty
	// 'time-activity-*', //         Raporty → Czas i aktywność
	// 'weekly-*', //                Raporty → Tygodniowy
	// 'dashboards', //              Pulpity
	// 'settings', //                Ustawienia (link na dole paska)
];

/** Whether the GARD allowlist is on, i.e. the sidebar shows only the listed entries. */
export function isGardSidebarAllowlistOn(): boolean {
	return Array.isArray(GARD_SIDEBAR_ALLOWED_IDS);
}

/**
 * Keeps the listed entries of an already mapped sidebar tree (`children` filled by `mapMenuSections`): a listed entry
 * stays with its listed children only; an unlisted one goes, and its listed descendants move up to its level.
 */
export function applyGardSidebarAllowlist(
	sections: NavMenuSectionItem[],
	allowed: readonly string[] | null = GARD_SIDEBAR_ALLOWED_IDS
): NavMenuSectionItem[] {
	if (!allowed) {
		return sections;
	}
	const exact = new Set(allowed.filter((id) => !id.endsWith('*')));
	const prefixes = allowed.filter((id) => id.endsWith('*')).map((id) => id.slice(0, -1));
	const isListed = (id: string) => exact.has(id) || prefixes.some((prefix) => id?.startsWith(prefix));
	const filterLevel = (items: NavMenuSectionItem[]): NavMenuSectionItem[] =>
		(items ?? []).flatMap((item) => {
			const children = filterLevel((item.children ?? []) as NavMenuSectionItem[]);
			if (!isListed(item.id)) {
				return children;
			}
			if (!item.children) {
				return [item];
			}
			return [{ ...item, children: children.length ? children : undefined }];
		});
	return filterLevel(sections);
}
