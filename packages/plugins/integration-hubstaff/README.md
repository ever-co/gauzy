# @gauzy/plugin-integration-hubstaff

This library was generated with [Nx](https://nx.dev).

## Overview

The Integration Hubstaff plugin is a Gauzy plugin that provides a user-friendly interface for integrating Hubstaff with the Gauzy platform.

## Features

- **Integration Hubstaff**: Provides a user-friendly interface for integrating Hubstaff with the Gauzy platform.
- **Sync runs**: Imports in the background, a run at a time, with its progress, its result and the records it left.

## Sync runs

A sync run imports a connection's Hubstaff data in the background: the request that starts it answers at once, and the
run goes on after it. Runs are behind the feature `FEATURE_HUBSTAFF_SYNC_RUNS`, which is off for every tenant until it is
turned on for it. While it is off, the routes below answer `404`, and the Hubstaff page and `POST /auto-sync` work as
they always did.

All routes start with `/api/integration/hubstaff/:integrationId`.

| Route                      | Permission         | What it does                                                                                   |
| -------------------------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| `GET /sync-state`          | `INTEGRATION_VIEW` | The sync options, how far the last run read, and whether Hubstaff still accepts the connection |
| `PUT /sync-state`          | `INTEGRATION_EDIT` | Changes the sync options; what the body leaves out keeps its value                             |
| `POST /runs`               | `INTEGRATION_EDIT` | Starts a run (`202`)                                                                           |
| `GET /runs?cursor=`        | `INTEGRATION_VIEW` | The runs, newest first, 50 a page; `nextCursor` reads the next page                            |
| `GET /runs/:runId`         | `INTEGRATION_VIEW` | One run                                                                                        |
| `POST /runs/:runId/cancel` | `INTEGRATION_EDIT` | Asks a live run to stop; what it imported is kept                                              |

### Starting a run

```json
{ "hubstaffOrganizationId": "123456", "start": "2026-03-01", "end": "2026-03-31", "full": false }
```

- `start` and `end` are the first and the last day of the time imported, UTC days, both or none, at most 92 days. They
  may be left out in the `CHANGES` mode once a run of the same Hubstaff organization succeeded: the run then goes on from
  there.
- `full` reads the tasks of every project in the `CHANGES` mode. In the `RANGE` mode every run is full.
- Send an `Idempotency-Key` header and repeat it when the answer is lost: the same start then answers the first run
  instead of starting another. A refusal is kept for its key too, so a corrected start needs a new key.
- A connection has one live run at a time. While it has one, a start answers `409` with the code
  `HUBSTAFF_SYNC_IN_PROGRESS` and that run.

### Following a run

A run goes through the steps `projects`, `clients`, `tasks`, `time`, `activities`, `screenshots` and `finish`. It has
no `outcome` while it is live; the page reads it every five seconds until it has one:

| Outcome                 | Meaning                                                               |
| ----------------------- | --------------------------------------------------------------------- |
| `SUCCEEDED`             | Everything it read was imported, or is listed among its issues        |
| `RATE_LIMITED`          | Hubstaff's request limit asked for longer waits than the run may make |
| `AUTHORIZATION_EXPIRED` | Hubstaff no longer accepts the connection: authorize it again         |
| `CANCELLED`             | A person stopped it                                                   |
| `FAILED`                | `step` says where it stopped                                          |

`counts` holds the records imported per kind. `issues` lists the first 200 records the run left, each with its reason, and
`issuesNotListed` counts the others:

| Reason                           | Meaning                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------ |
| `not-imported-here`              | The same time is already there, and this connection did not import it          |
| `locked`                         | The time log is on an approved or billed timesheet                             |
| `edited`                         | A person changed the time log after the import                                 |
| `slots-not-saved`                | Part of the time could not be saved; the next full run of its days tries again |
| `several-contacts-have-its-name` | Several contacts have the name of the client, so none is linked                |
| `linking-not-confirmed`          | Linking clients by name waits until its preview is confirmed                   |

### Options

| Option              | Values             | Default | Meaning                                                                          |
| ------------------- | ------------------ | ------- | -------------------------------------------------------------------------------- |
| `syncMode`          | `RANGE`, `CHANGES` | `RANGE` | Everything in the days asked for, or the changes since the last run              |
| `updateMarginHours` | 1 to 168           | 48      | `CHANGES`: how far before the last run a run reads again                         |
| `fullRunEveryDays`  | 1 to 30            | 7       | `CHANGES`: how often a run is a full one                                         |
| `linkClientsByName` | `true`, `false`    | `false` | Links new clients to the contact of the same name, once its preview is confirmed |

The settings of the Hubstaff page offer the first three. They do not offer `linkClientsByName`: the page cannot confirm
its preview yet, and new clients would wait for that.

### Pacing and limits

- Requests of one connection are spaced at least one second apart, and four seconds while Hubstaff states no limit.
- A "too many requests" answer is waited for as long as Hubstaff asks, up to 15 minutes at once.
- A run waits for Hubstaff for two hours in all, then ends as `RATE_LIMITED`; the lists of organizations and projects on
  the page wait for 20 seconds.
- A step that fails is tried three times in all. A run may take 24 hours.

## Building

Run `yarn nx build plugin-integration-hubstaff` to build the library.

## Running unit tests

Run `yarn nx test plugin-integration-hubstaff` to execute the unit tests via [Jest](https://jestjs.io).

## Publishing

After building your library with `yarn nx build plugin-integration-hubstaff`, go to the dist folder `dist/packages/plugins/integration-hubstaff` and run `npm publish`.

## Installation

Install the Integration Hubstaff plugin using your preferred package manager:

```bash
npm install @gauzy/plugin-integration-hubstaff
# or
yarn add @gauzy/plugin-integration-hubstaff
```
