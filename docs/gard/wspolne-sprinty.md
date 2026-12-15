# GARD: wspólne sprinty dla całej organizacji

Zmiana forka MapMakeronline/gauzy (gałąź `gard/release-overview`), decyzje z 15.12.2026.
Ten plik jest dla osoby, która scala kolejną wersję Gauzy od Ever Co.: mówi, co w modelu sprintu
jest u nas inaczej i gdzie tego szukać. W kodzie zmiany są oznaczone komentarzem `[GARD]`.

## Zasada

- Sprint należy do **organizacji**, nie do projektu. Jeden tygodniowy sprint trzyma zadania z dowolnych projektów.
- Zadanie wskazuje sprint przez `task.organizationSprintId` i **zachowuje własny** `task.projectId`,
  więc czas pracy i raporty liczą się dla projektu zadania.
- Nie da się założyć sprintu tylko dla jednego projektu: API zapisuje każdy sprint z pustym `projectId`.
- W organizacji trwa naraz jeden sprint. Nowy zaczyna się przez „Nowy sprint” na stronie Zadania → Sprint,
  który kończy bieżący i przenosi niedokończone zadania ze wszystkich projektów.

W standardowym Gauzy sprint jest częścią projektu (`organization_sprint.projectId NOT NULL`). To jest
miejsce, w którym przy scalaniu będą konflikty.

## Co jest zmienione

| Obszar | Plik | Co |
|---|---|---|
| Baza | `packages/core/src/lib/database/migrations/1791000095700-AlterOrganizationSprintProjectNullable.ts` | `organization_sprint.projectId` bez `NOT NULL` (Postgres, MySQL, SQLite) |
| Model | `packages/core/src/lib/organization-sprint/organization-sprint.entity.ts`, `packages/contracts/src/lib/organization-sprint.model.ts` | `projectId` opcjonalne |
| API | `packages/core/src/lib/organization-sprint/organization-sprint.service.ts` | `create`/`update` nie zapisują projektu; „jeden otwarty sprint” i `complete` liczone w organizacji |
| API | `packages/core/src/lib/tasks/overview/task-overview.service.ts` | sprint w przeglądzie zadań nie ma nazwy projektu |
| GraphQL | `packages/core/src/lib/organization-sprint/schema/organization-sprint.type.gql` | `CreateOrganizationSprintInput.projectId` opcjonalne |
| Formularz zadania | `packages/ui-core/shared/src/lib/tasks/sprint-select/` | pole Sprint (`ga-sprint-select`): sprinty organizacji, domyślnie bieżący, opcja „Bez sprintu” |
| Formularz zadania | `add-task-dialog`, `my-task-dialog`, `team-task-dialog` | używają `ga-sprint-select`; zmiana projektu nie rusza sprintu |
| Szybkie dodawanie | `packages/ui-core/shared/src/lib/tasks/task-select/task/task.component.ts` | zadanie dodane samym tytułem trafia do bieżącego sprintu |
| Tablica Sprint | `packages/plugins/task-views-ui/src/lib/components/sprint-board-page/`, `models/sprint-board-projects.ts` | filtr po projekcie; „Nowy sprint” bez projektu |
| Widoki zadań | `packages/plugins/task-views-ui/src/lib/models/standing-sprints.ts` | filtr projektu w widoku nie ukrywa sprintów |
| Projekt | `packages/ui-core/shared/src/lib/project/project-mutation/project-mutation.component.ts`, `apps/gauzy/.../task-settings/project-view` | zakładka i ustawienia sprintów projektu wyłączone |

Testy tych reguł: `organization-sprint.org-wide.spec.ts`, `organization-sprint-project-nullable-migration.spec.ts`,
`add-task-dialog.component.spec.ts` (sekcja „sprint of a task”), `sprint-select.utils.spec.ts`,
`sprint-board-projects.spec.ts`, `standing-sprints.spec.ts`.

## Czego ta zmiana nie obejmuje

- Stary układ listy zadań projektu w trybie „Sprint” (`tasks-sprint-view`, projekt z `taskListType = SPRINT`)
  dalej szuka sprintów projektu, więc dla wspólnych sprintów pokaże same zadania bez sprintu. Sprinty ogląda się
  na stronie Zadania → Sprint.
- Timer desktopowy (gałąź `gard/timer-022`) pyta o sprinty wybranego projektu
  (`time-tracker.service.ts`, `getProjectSprints`). Dla wspólnych sprintów dostanie pustą listę: nie wysypie się,
  ale zadanie dodane z timera nie trafi do sprintu, dopóki timer nie zacznie pytać o sprinty organizacji.
- Lista sprintów jest filtrowana po dacie w przeglądarce (API oddaje wszystkie sprinty organizacji).
