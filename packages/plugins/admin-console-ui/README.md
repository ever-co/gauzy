# @gauzy/plugin-admin-console-ui

Settings > Administration of the Gauzy web app: the screens of the administration console, over the API of
[`@gauzy/plugin-admin-console`](../admin-console).

| Page        | Path (under `/pages/settings/administration`) | What it shows                                                                                                                            | Permission           |
| ----------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Overview    | `/`                                           | Each area the person may open with its counts, and links to the user, invitation and feature pages                                       | any of the console's |
| Jobs        | `/jobs`                                       | Every background job with its schedule, state, last and next run, and how many runs of 14 days failed; filters by text, state and plugin | `ADMIN_JOBS_VIEW`    |
| Job         | `/jobs/:jobId`                                | One job: its attempts per day as a chart or a table, and its run history; pause, resume and run now with `ADMIN_JOBS_MANAGE`             | `ADMIN_JOBS_VIEW`    |
| Workers     | `/workers`                                    | The processes that report a heartbeat, the ones that stopped, and the jobs and queues each serves                                        | `ADMIN_JOBS_VIEW`    |
| Queues      | `/queues`                                     | The counts of each queue, and the events and webhook deliveries that wait                                                                | `ADMIN_JOBS_VIEW`    |
| Failed jobs | `/dead-letters`                               | The jobs that used up their attempts, with their error and payload; replay, or discard with a reason                                     | `ADMIN_JOBS_MANAGE`  |

## When it is shown

The Settings entry and the routes need the feature `FEATURE_ADMIN_CONSOLE` (off by default) and at least one of the
permissions `ADMIN_CONSOLE_VIEW`, `ADMIN_JOBS_VIEW` and `ADMIN_JOBS_MANAGE`. The feature is set for the tenant; an
organization with a setting of its own goes by that one, here as in the API. With the feature off the app looks as it
does without the plugin.

The jobs, workers, queues and failed jobs belong to the installation, not to a tenant. The API answers them only to the
operator of the installation, whatever permissions a person holds; anybody else who opens the console reads that in one
sentence, and the menu drops those pages.

## What the pages do

- They show what the API answered when the page was opened or refreshed; they do not refresh by themselves.
- A change is made only from a dialog that names it. Pausing, resuming and discarding ask for the reason the API
  records; when the API refuses, the dialog stays open with what was typed.
- "Run now" asks for a run. The next process that takes the request starts it, so the page says it was requested.
- The run chart is drawn from one read of the run history, at most 500 attempts of the last 14 days. A job that runs
  more often is shown for the time those attempts cover, by hour when that is less than four days, and the page says
  since when.

## Tests

```bash
yarn nx test plugin-admin-console-ui
```
