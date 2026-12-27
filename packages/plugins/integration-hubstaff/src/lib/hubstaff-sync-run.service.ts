import {
	BadRequestException,
	ConflictException,
	HttpException,
	Injectable,
	Logger,
	NotFoundException,
	OnModuleInit
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Equal, LessThan } from 'typeorm';
import {
	HubstaffAuthorizationState,
	HubstaffErrorCode,
	HubstaffRunOutcome,
	HubstaffSyncMode,
	ID,
	IHubstaffRun,
	IHubstaffRunStartInput,
	IIntegrationMap,
	IIntegrationTenant,
	IntegrationEntity,
	OperationStatus
} from '@gauzy/contracts';
import {
	FeatureService,
	IntegrationTenantSyncService,
	IOperationStepContext,
	Operation,
	OperationLeaseLostError,
	OperationRegistry,
	OperationService,
	RequestContext
} from '@gauzy/core';
import { HubstaffWaitBudget, HUBSTAFF_SYNC_WAIT_BUDGET_MS } from './hubstaff-request-pacer';
import { HubstaffService, projectsBySourceId } from './hubstaff.service';
import { HubstaffSyncStateService } from './hubstaff-sync-state.service';
import { HubstaffFeatures } from './hubstaff.features';
import { HubstaffSyncEvents } from './hubstaff-sync.events';
import { activityWindows } from './hubstaff-time-import';
import { clientLinkingOf } from './hubstaff-client-linking';
import {
	HUBSTAFF_RUN_MAX_DAYS,
	newProjectsSince,
	planRunWindow,
	progressOf,
	runEndOf,
	startOfDay
} from './hubstaff-run-window';
import {
	addCount,
	addIssue,
	countOf,
	HUBSTAFF_SYNC_AGGREGATE,
	HUBSTAFF_SYNC_LEASE_MS,
	HUBSTAFF_SYNC_OPERATION,
	HUBSTAFF_SYNC_STEP_RETRY,
	HubstaffSyncStep,
	hubstaffSyncRunDefinition,
	IHubstaffSyncRunInput,
	IHubstaffSyncRunVariables,
	outcomeOfRefusal
} from './hubstaff-sync-run.definition';

/** How many runs one page of a connection's runs lists. */
export const HUBSTAFF_RUNS_PAGE_SIZE = 50;

/** A page of a connection's runs, newest first. */
export interface IHubstaffRunPage {
	items: IHubstaffRun[];
	/** Passed back as `cursor`, it reads the next page; none on the last page. */
	nextCursor?: string;
}

/** How long a run may wait to be driven after it is started before another start drives it. */
export const HUBSTAFF_RUN_UNDRIVEN_MS = 60_000;

/** The statuses of a run still going. */
const LIVE_STATUSES: ReadonlyArray<OperationStatus> = [
	OperationStatus.PENDING,
	OperationStatus.RUNNING,
	OperationStatus.COMPENSATING
];

/**
 * Hubstaff sync runs: an import of a connection's records that goes on after the request that started it, one step per
 * kind of record, recorded as a core operation of type `HUBSTAFF_SYNC` held on the connection, so one connection has
 * one live run at a time. Each step is tried three times before the run fails; a run that Hubstaff refuses (its access
 * expired, or its request limit did not free in time) ends early, keeping what it imported, and says why.
 */
@Injectable()
export class HubstaffSyncRunService implements OnModuleInit {
	private readonly logger = new Logger(HubstaffSyncRunService.name);

	constructor(
		private readonly _registry: OperationRegistry,
		private readonly _operations: OperationService,
		private readonly _hubstaff: HubstaffService,
		private readonly _states: HubstaffSyncStateService,
		private readonly _syncs: IntegrationTenantSyncService,
		private readonly _features: FeatureService,
		private readonly _events: HubstaffSyncEvents
	) {}

	onModuleInit(): void {
		this._registry.register(
			HUBSTAFF_SYNC_OPERATION,
			hubstaffSyncRunDefinition({
				[HubstaffSyncStep.PROJECTS]: (input, context) => this.importProjects(input, context),
				[HubstaffSyncStep.CLIENTS]: (input, context) => this.importClients(input, context),
				[HubstaffSyncStep.TASKS]: (input, context) => this.importTasks(input, context),
				[HubstaffSyncStep.TIME]: (input, context) => this.importTime(input, context),
				[HubstaffSyncStep.ACTIVITIES]: (input, context) => this.importActivities(input, context),
				[HubstaffSyncStep.SCREENSHOTS]: (input, context) => this.importScreenshots(input, context),
				[HubstaffSyncStep.FINISH]: (input, context) => this.finish(input, context)
			})
		);
	}

	/**
	 * Starts a run of a connection and lets it go on after the answer. A start with a key the connection started a run
	 * with answers that run, whatever it became, and starts nothing: a client that lost the answer sends it again.
	 *
	 * @throws NotFoundException when the caller's tenant has no such Hubstaff connection within its organizations.
	 * @throws BadRequestException when the range or the Hubstaff organization is missing or out of bounds.
	 * @throws ConflictException `HUBSTAFF_SYNC_IN_PROGRESS`, naming the live run, while the connection has one.
	 * @throws ConflictException `HUBSTAFF_SYNC_SCOPE_MISMATCH` when the caller works in another organization than the
	 * connection's: its steps would refuse to run there.
	 */
	async start(
		integrationId: ID,
		input: IHubstaffRunStartInput,
		options: { idempotencyKey?: string } = {}
	): Promise<IHubstaffRun> {
		const asked = checkedRunInput(input);
		const connection = await this._states.connection(integrationId);
		const organizationId = connection.organizationId ?? RequestContext.currentOrganizationId();
		if (!organizationId) {
			throw new BadRequestException(
				'The Hubstaff connection belongs to no organization: state the organization.'
			);
		}
		const current = RequestContext.currentOrganizationId();
		if (current && current !== organizationId) {
			throw new ConflictException(
				'HUBSTAFF_SYNC_SCOPE_MISMATCH: this Hubstaff connection belongs to another organization; start its run from that organization.'
			);
		}
		// A start sent again with its key answers the run that key started, before anything is planned: the
		// connection's settings may have changed since, and would plan another run, or refuse one
		const submission = submissionKeyOf(connection.id as ID, options.idempotencyKey);
		if (submission) {
			const repeated = await this._operations.findByIdempotencyKey(HUBSTAFF_SYNC_OPERATION, submission, {
				tenantId: connection.tenantId as ID,
				organizationId
			});
			if (repeated) {
				return await this.answerRepeat(repeated, connection, organizationId);
			}
		}
		const now = Date.now();
		// A connection of no organization imports into the organization that starts its run, while its progress would
		// name none: it continues no progress, so a run of one organization never skips the days of another's
		const keepsProgress = !!connection.organizationId;
		const stored = await this._states.stateFor(connection);
		const state = keepsProgress ? stored : { ...stored, timeWatermark: null, lastFullRunAt: null };
		if (!keepsProgress && state.syncMode === HubstaffSyncMode.CHANGES && !(asked.start && asked.end)) {
			throw new BadRequestException(
				'start and end are needed: a Hubstaff connection of no organization keeps no progress to continue'
			);
		}
		const window = planRunWindow(state, asked, now);

		const runInput: IHubstaffSyncRunInput = {
			integrationId: connection.id as ID,
			tenantId: connection.tenantId as ID,
			organizationId,
			hubstaffOrganizationId: asked.hubstaffOrganizationId,
			...window,
			...(keepsProgress ? {} : { recordsProgress: false as const }),
			startedAt: new Date(now).toISOString(),
			...(window.full
				? {}
				: {
						newProjectsSince: newProjectsSince(
							window,
							progressOf(state, asked.hubstaffOrganizationId)
						).toISOString()
					})
		};
		const { operation, created } = await this._operations.start({
			type: HUBSTAFF_SYNC_OPERATION,
			input: { ...runInput },
			aggregateType: HUBSTAFF_SYNC_AGGREGATE,
			aggregateId: connection.id as ID,
			tenantId: connection.tenantId as ID,
			organizationId,
			...(submission ? { idempotencyKey: submission } : {})
		});
		// The same start sent twice at once: this one answers the run the other started. A run of another
		// organization (a connection of none) is another start's, whatever its key
		const isRepeat =
			submission && operation.idempotencyKey === submission && organizationOf(operation) === organizationId;
		if (!created && isRepeat) {
			return await this.answerRepeat(operation, connection, organizationId);
		}
		if (!created) {
			await this.resumeIfStranded(operation, connection, organizationId);
			throw new ConflictException({
				code: HubstaffErrorCode.SYNC_IN_PROGRESS,
				message: `Run ${operation.id} of this Hubstaff connection has not finished; start another once it has.`,
				run: await this.runOf(operation)
			});
		}

		// Recorded before it is driven, and only over the run read as the latest, so this one's record cannot replace
		// that of a later run; a record that fails does not stop the run, which is driven all the same
		try {
			await this._states.recordRun(connection, operation.id as ID, stored.lastRunId ?? null);
		} catch (error) {
			this.logger.warn(
				`Hubstaff sync run ${operation.id} could not be recorded on its connection: ${(error as Error)?.message}`
			);
		}
		void this.drive(operation.id as ID);
		return await this.answerOf(operation);
	}

	/**
	 * The answer to a start sent again with its key: the run that key started, as it is now. A live run nobody drives
	 * is driven again first, as another start would.
	 *
	 * @param operation The run the key started.
	 * @param connection The connection the run is of.
	 * @param organizationId The organization the start is asked in.
	 */
	private async answerRepeat(
		operation: Operation,
		connection: IIntegrationTenant,
		organizationId: ID
	): Promise<IHubstaffRun> {
		await this.resumeIfStranded(operation, connection, organizationId);
		return await this.answerOf(operation);
	}

	/**
	 * The answer to a start: its run, as `runOf` gives it, or without its current step when the steps cannot be read.
	 * The run is started by then: a failed read must not answer the start with an error the route keeps for its key, so
	 * that a start sent again with the key would be refused instead of answered with its run.
	 *
	 * @param operation The run the start started or found.
	 */
	private async answerOf(operation: Operation): Promise<IHubstaffRun> {
		try {
			return await this.runOf(operation);
		} catch (error) {
			const reason = (error as Error)?.message;
			this.logger.warn(
				`Hubstaff sync run ${operation.id} is started, but its steps could not be read: ${reason}`
			);
			return await this.runOf(operation, []);
		}
	}

	/**
	 * Drives again a live run nobody drives (its start stopped before driving it, or the process driving it stopped and
	 * its lease lapsed): asking for another run resumes it. Only from the organization it was started for: a connection
	 * of no organization may hold a run another organization started, whose steps would refuse this one's scope and
	 * fail it. The run is recorded on the connection first, as its start would have: a start that stopped before
	 * recording it, or whose record failed, left the connection naming the run before it, and the run's end would then
	 * write no progress.
	 *
	 * @param operation A run of the connection.
	 * @param connection The connection.
	 * @param organizationId The organization the start is asked in.
	 */
	private async resumeIfStranded(
		operation: Operation,
		connection: IIntegrationTenant,
		organizationId: ID
	): Promise<void> {
		const startedHere = organizationOf(operation) === organizationId;
		if (!startedHere || !isStranded(operation, Date.now())) {
			return;
		}
		await this.recordStrandedRun(connection, operation);
		void this.drive(operation.id as ID);
	}

	/**
	 * Records a stranded run on its connection, unless the connection names it already, or names a run started after
	 * it: an attempt that read the connection after another one resumed this run, which ended and let a newer run
	 * start, must not take that run's place. The record is the start's own compare-and-set: it replaces only the
	 * run the connection was read naming, so a run recorded meanwhile is kept. A record that fails is logged, as the
	 * start's is, and the run is driven still.
	 *
	 * @param connection The connection.
	 * @param stranded The stranded run.
	 */
	private async recordStrandedRun(connection: IIntegrationTenant, stranded: Operation): Promise<void> {
		const runId = stranded.id as ID;
		try {
			const { lastRunId } = await this._states.stateFor(connection);
			if (lastRunId === runId) {
				return;
			}
			const named = lastRunId ? await this._operations.findById(lastRunId) : null;
			const startedAt = (run: Operation) => new Date(run.createdAt).getTime();
			const namesNewerRun = !!named && startedAt(named) > startedAt(stranded);
			if (namesNewerRun) {
				return;
			}
			await this._states.recordRun(connection, runId, lastRunId ?? null);
		} catch (error) {
			this.logger.warn(
				`Hubstaff sync run ${runId} could not be recorded on its connection: ${(error as Error)?.message}`
			);
		}
	}

	/** A connection's runs, newest first, a page at a time. */
	async list(integrationId: ID, cursor?: string): Promise<IHubstaffRunPage> {
		const connection = await this._states.connection(integrationId);
		const before = cursorOf(cursor);
		const runs = {
			type: HUBSTAFF_SYNC_OPERATION,
			aggregateType: HUBSTAFF_SYNC_AGGREGATE,
			aggregateId: connection.id
		};
		// Newest first, then by id: runs started in the same instant are neither skipped nor listed twice
		const operations = await this._operations.listOperations({
			where: before
				? [
						{ ...runs, createdAt: LessThan(before.at) },
						{ ...runs, createdAt: Equal(before.at), id: LessThan(before.id) }
					]
				: runs,
			order: { createdAt: 'DESC', id: 'DESC' },
			take: HUBSTAFF_RUNS_PAGE_SIZE + 1
		} as never);
		const page = operations.slice(0, HUBSTAFF_RUNS_PAGE_SIZE);
		const last = page[page.length - 1];
		return {
			items: await Promise.all(page.map((operation) => this.runOf(operation))),
			...(operations.length > HUBSTAFF_RUNS_PAGE_SIZE && last?.createdAt
				? { nextCursor: `${new Date(last.createdAt).toISOString()}~${last.id}` }
				: {})
		};
	}

	/** @throws NotFoundException when the connection has no such run. */
	async get(integrationId: ID, runId: ID): Promise<IHubstaffRun> {
		return await this.runOf(await this.operationOf(integrationId, runId));
	}

	/**
	 * Asks a live run to stop: the step it is in stops at its next window of time, or ends, and no step starts after
	 * it. What it imported before is kept. A run whose sync is being stamped as complete is past stopping, and
	 * succeeds.
	 *
	 * @throws NotFoundException when the connection has no such run.
	 * @throws ConflictException when the run has already ended.
	 */
	async cancel(integrationId: ID, runId: ID): Promise<IHubstaffRun> {
		await this.operationOf(integrationId, runId);
		const operation = await this._operations.cancel(runId, { reason: 'Cancelled by a person' });
		return await this.runOf(operation);
	}

	/**
	 * Drives a started run in the background, in the request's context: its steps read and write the tenant and the
	 * organization the request was made in, which `scopeOf` holds them to.
	 */
	private async drive(operationId: ID): Promise<void> {
		try {
			await this._operations.execute(operationId, { leaseMs: HUBSTAFF_SYNC_LEASE_MS });
		} catch (error) {
			this.logger.error(`Hubstaff sync run ${operationId} stopped: ${(error as Error)?.message ?? error}`);
		}
	}

	/** A run of the connection, read in the caller's tenant. */
	private async operationOf(integrationId: ID, runId: ID): Promise<Operation> {
		const connection = await this._states.connection(integrationId);
		const operation = await this._operations.findOperation(runId);
		if (
			!operation ||
			operation.type !== HUBSTAFF_SYNC_OPERATION ||
			operation.aggregateType !== HUBSTAFF_SYNC_AGGREGATE ||
			operation.aggregateId !== connection.id
		) {
			throw new NotFoundException('Hubstaff sync run not found');
		}
		return operation;
	}

	/** A run as the routes answer it: its range, its progress and its result, never a credential. */
	private async runOf(
		operation: Operation,
		known?: Awaited<ReturnType<OperationService['findSteps']>>
	): Promise<IHubstaffRun> {
		const input = (operation.input ?? {}) as Partial<IHubstaffSyncRunInput>;
		const variables = (operation.state?.variables ?? {}) as IHubstaffSyncRunVariables;
		const steps = known ?? (await this._operations.findSteps(operation.id as ID));
		const current =
			steps.find((step) => step.status === 'RUNNING' || step.status === 'FAILED') ??
			steps.find((step) => step.status === 'PENDING');
		const live = LIVE_STATUSES.includes(operation.status);
		return {
			id: operation.id as ID,
			integrationId: (input.integrationId ?? operation.aggregateId) as ID,
			status: operation.status,
			...(live
				? {}
				: { outcome: outcomeOf(operation.status, variables, operation.state?.cancelRequested === true) }),
			...(current ? { step: current.name } : {}),
			hubstaffOrganizationId: input.hubstaffOrganizationId,
			start: input.start,
			end: input.end,
			full: isFull(input),
			counts: variables.counts ?? {},
			issues: variables.issues ?? [],
			issuesNotListed: variables.issuesNotListed ?? 0,
			createdAt: operation.createdAt,
			finishedAt: live ? null : (operation.finishedAt ?? operation.updatedAt ?? null)
		};
	}

	/*
	|--------------------------------------------------------------------------
	| The steps
	|--------------------------------------------------------------------------
	*/

	private async importProjects(input: IHubstaffSyncRunInput, context: IOperationStepContext): Promise<void> {
		await this.step(input, context, async (variables, token) => {
			variables.entities = await this._hubstaff.syncedEntitiesOf(input.integrationId);
			if (!variables.entities.projects) {
				variables.projects = [];
				return;
			}
			const projects = await this._hubstaff.importProjects(
				input.hubstaffOrganizationId,
				input.integrationId,
				input.organizationId,
				token
			);
			variables.projects = (projects ?? [])
				.filter(Boolean)
				.map((project) => ({ sourceId: String(project.sourceId), gauzyId: project.gauzyId as ID }));
			if (!isFull(input)) {
				// A run of changes reads the tasks of the projects first imported since the progress it continues: its
				// own, and those of a run that failed before reading their tasks
				const since = new Date(input.newProjectsSince ?? `${input.start}T00:00:00Z`);
				const recent = await this._hubstaff.mappedSourceIds(
					input.integrationId,
					input.organizationId,
					IntegrationEntity.PROJECT,
					since
				);
				variables.newProjects = variables.projects
					.map(({ sourceId }) => sourceId)
					.filter((sourceId) => recent.has(sourceId));
			}
			addCount(variables, 'project', variables.projects.length);
		});
	}

	private async importClients(input: IHubstaffSyncRunInput, context: IOperationStepContext): Promise<void> {
		await this.step(input, context, async (variables, token) => {
			if (!variables.entities?.clients) {
				return;
			}
			const connection = {
				id: input.integrationId,
				tenantId: input.tenantId,
				organizationId: input.organizationId
			} as IIntegrationTenant;
			const linking = clientLinkingOf(await this._states.stateFor(connection));
			const clients = await this._hubstaff.importClients(
				input.hubstaffOrganizationId,
				input.integrationId,
				input.organizationId,
				token,
				linking
			);
			addCount(variables, 'client', countOf(clients));
		});
	}

	private async importTasks(input: IHubstaffSyncRunInput, context: IOperationStepContext): Promise<void> {
		await this.step(input, context, async (variables, token, checkpoint) => {
			if (!variables.entities?.tasks || !variables.projects?.length) {
				return;
			}
			// Without time, the projects worked on are not known: every project's tasks are read
			if (isFull(input) || !variables.entities?.activities) {
				const tasks = await this._hubstaff.importTasks(
					projectMapsOf(variables),
					input.integrationId,
					input.organizationId,
					token
				);
				addCount(variables, 'task', countOf(tasks));
				return;
			}
			// A run of changes: the tasks of new projects here, those of projects worked on with their time
			await this.importTasksOf(variables.newProjects ?? [], input, variables, token, checkpoint);
		});
	}

	/**
	 * Imports the run's time a window of at most seven days at a time, recording after each window how far it got: a
	 * step tried again, or a run resumed, starts at the first window not done. A cancelled run stops between windows.
	 */
	private async importTime(input: IHubstaffSyncRunInput, context: IOperationStepContext): Promise<void> {
		await this.step(input, context, async (variables, token, checkpoint) => {
			if (!variables.entities?.activities || !variables.projects?.length) {
				return;
			}
			const projects = projectsBySourceId(variables.projects);
			const windows = activityWindows(input.start, dayAfter(input.end));
			for (let index = variables.timeWindowsDone ?? 0; index < windows.length; index++) {
				if (await context.cancelRequested()) {
					return;
				}
				const imported = await this._hubstaff.importTimeWindow({
					projects,
					integrationId: input.integrationId,
					token,
					organizationId: input.organizationId,
					hubstaffOrganizationId: input.hubstaffOrganizationId,
					window: windows[index],
					carried: variables.carriedSlots ?? [],
					last: index === windows.length - 1,
					...(isFull(input) || !variables.entities?.tasks
						? {}
						: {
								beforeSync: (worked: string[]) =>
									this.importTasksOf(worked, input, variables, token, checkpoint)
							})
				});
				addCount(variables, 'activity', imported.timeLogs.length);
				variables.timeWindowsDone = index + 1;
				variables.carriedSlots = imported.carried;
				await checkpoint();
			}
		});
	}

	private async importActivities(input: IHubstaffSyncRunInput, context: IOperationStepContext): Promise<void> {
		await this.step(input, context, async (variables, token) => {
			if (!variables.entities?.activities || !variables.projects?.length) {
				return;
			}
			const { application, urls } = await this._hubstaff.importActivities(
				projectMapsOf(variables),
				input.integrationId,
				input.organizationId,
				token,
				{ start: localDayOf(input.start), end: localDayOf(dayAfter(input.end)) }
			);
			addCount(variables, 'application', countOf(application));
			addCount(variables, 'url', countOf(urls));
		});
	}

	private async importScreenshots(input: IHubstaffSyncRunInput, context: IOperationStepContext): Promise<void> {
		await this.step(input, context, async (variables, token) => {
			if (!variables.entities?.screenshots || !variables.projects?.length) {
				return;
			}
			const screenshots = await this._hubstaff.importScreenshots(
				projectMapsOf(variables),
				input.integrationId,
				input.organizationId,
				token,
				{ start: localDayOf(input.start), end: localDayOf(dayAfter(input.end)) }
			);
			addCount(variables, 'screenshot', countOf(screenshots));
		});
	}

	/**
	 * Records how the run ended: a run that imported everything it was asked stamps the connection's sync (and
	 * announces it); one Hubstaff refused for its authorization marks the connection's authorization expired.
	 */
	private async finish(
		input: IHubstaffSyncRunInput,
		context: IOperationStepContext
	): Promise<Record<string, unknown>> {
		scopeOf(input);
		const variables = context.variables as IHubstaffSyncRunVariables;
		await this.forgetToldFailure(context, variables);
		// A run a person cancelled, even while this step waited to be tried again, stamps nothing. A run whose sync is
		// stamped succeeded, and one whose end facts were written ends as they tell: an attempt tried again after a
		// later write failed (its end facts, the connection's mark) finishes it, whatever was asked since.
		if (variables.outcome !== HubstaffRunOutcome.SUCCEEDED && !variables.endTold) {
			await this.refuseIfCancelled(context);
			// Only a run that imported everything stamps: with sync runs turned off since, it stamps nothing. A run
			// that ended early keeps how it ended, the feature on or off: it imports nothing more either way.
			if (!variables.outcome) {
				await this.refuseWhileOff(input);
			}
		}
		try {
			return await this.end(input, context, variables);
		} catch (error) {
			// A run whose sync is stamped, or whose end facts were written, ended as they tell: a write failing after
			// them (its end facts, the connection's mark) is not the run's end, and no second ending is told
			if (variables.outcome !== HubstaffRunOutcome.SUCCEEDED && !variables.endTold) {
				await this.tellFailed(input, context, variables, error);
			}
			throw error;
		}
	}

	/**
	 * A step that runs once the run's failure was told runs on an operator's retry: that failure no longer ends the
	 * run, and a cancel of the retry ends it cancelled. It is forgotten, and kept so, before the step does anything.
	 */
	private async forgetToldFailure(
		context: IOperationStepContext,
		variables: IHubstaffSyncRunVariables
	): Promise<void> {
		if (variables.failureTold) {
			delete variables.failureTold;
			await context.checkpointVariables?.();
		}
	}

	/** The last step's work: see `finish`. */
	private async end(
		input: IHubstaffSyncRunInput,
		context: IOperationStepContext,
		variables: IHubstaffSyncRunVariables
	): Promise<Record<string, unknown>> {
		const connection = { id: input.integrationId, tenantId: input.tenantId, organizationId: input.organizationId };
		// Hubstaff refused an authorization it accepted until this run: the connection's administrators are told once
		const refused = variables.outcome === HubstaffRunOutcome.AUTHORIZATION_EXPIRED;
		let authorizationExpired = false;
		if (refused) {
			const { authorizationState } = await this._states.stateFor(connection as IIntegrationTenant);
			authorizationExpired = authorizationState !== HubstaffAuthorizationState.EXPIRED;
		}
		// A run succeeds once its sync is stamped: a stamp that fails fails the step, which is tried again. The stamp
		// is the point of no return: a cancel read before it ends the run cancelled, even one asked while the
		// authorization was written; one asked while the stamp is written is too late, and the run succeeds. The
		// progress is written after the stamp, so a run whose stamp never went through leaves it where it was, and the
		// next run reads its days again.
		if (!variables.outcome) {
			// Sync runs turned off were refused before (see `finish`), outside what tells a failure
			await this.refuseIfCancelled(context);
			await this._states.recordAuthorization(connection as IIntegrationTenant, HubstaffAuthorizationState.OK);
			await this.refuseIfCancelled(context);
			await this._syncs.recordSyncCompleted(input.integrationId, {
				tenantId: input.tenantId,
				organizationId: input.organizationId,
				counts: variables.counts ?? {}
			});
			await this.recordProgress(input, context, connection as IIntegrationTenant);
			variables.outcome = HubstaffRunOutcome.SUCCEEDED;
			// Kept with the run at once: an attempt tried again after its end facts failed does not stamp it twice
			await context.checkpointVariables?.();
		}
		// The run's end facts are written next: one that cannot be written fails the step, which is tried again. Once
		// written, they are kept with the run, so an attempt tried again after a later failure (the expiry's mark)
		// appends none again. The end's id is kept before them, with what they tell: an attempt stopped between
		// writing them and keeping that it did asks for the same facts, finds them by it on the outbox, and appends
		// none either.
		if (!variables.endTold) {
			if (!variables.endId) {
				variables.endId = randomUUID();
				variables.endTellsExpiry = authorizationExpired;
				await context.checkpointVariables?.();
			}
			await this._events.runEnded(
				input,
				context,
				variables,
				{ outcome: variables.outcome, authorizationExpired: variables.endTellsExpiry === true },
				{ endId: variables.endId }
			);
			variables.endTold = true;
			await context.checkpointVariables?.();
		}
		// The connection is marked expired once its fact is written: an attempt whose facts failed leaves it as it was,
		// so the next attempt tells the expiry still; one whose mark failed marks it again, telling nothing twice. An
		// end that tells no expiry (the connection had expired already) marks nothing, so a connection reauthorized
		// before an attempt tried again is not marked expired with no fact to tell it. A run whose end was decided
		// before this was kept marks as before.
		if (refused && variables.endTellsExpiry !== false) {
			await this._states.recordAuthorization(
				connection as IIntegrationTenant,
				HubstaffAuthorizationState.EXPIRED
			);
		}
		// The slots and projects the steps passed one another are dropped: only the result stays on the run.
		delete variables.carriedSlots;
		delete variables.projects;
		delete variables.newProjects;
		delete variables.taskProjects;
		return {
			outcome: variables.outcome,
			counts: variables.counts ?? {},
			issues: variables.issues ?? [],
			issuesNotListed: variables.issuesNotListed ?? 0
		};
	}

	/**
	 * Moves the connection's progress to the end of a run whose sync is stamped: the next run of changes reads from
	 * there, less the margin. A write that fails is logged and the run still succeeds: trying the step again would
	 * stamp the sync twice, while progress left behind only makes the next run read some days again, importing nothing
	 * twice. A run that read no time (its activities or projects not synced) moves nothing: the days it covered would
	 * read as imported once their time is synced.
	 */
	private async recordProgress(
		input: IHubstaffSyncRunInput,
		context: IOperationStepContext,
		connection: IIntegrationTenant
	): Promise<void> {
		const variables = context.variables as IHubstaffSyncRunVariables;
		const recorded = input.recordsProgress !== false && !!input.startedAt;
		if (!recorded || !variables.entities?.activities || !variables.projects?.length) {
			return;
		}
		try {
			const end = runEndOf(
				{ start: input.start, end: input.end, full: isFull(input) },
				Date.parse(input.startedAt),
				input.hubstaffOrganizationId,
				await this._states.stateFor(connection)
			);
			if (end) {
				// A full run that left time to import again counts as full from its first day only: the next full run
				// reads its days again, while the progress moves on
				const held =
					end.fullRunAt && variables.leftForLater ? { fullRunAt: new Date(startOfDay(input.start)) } : {};
				await this._states.recordRunEnd(connection, { ...end, ...held, runId: context.operationId });
			}
		} catch (error) {
			this.logger.warn(
				`Hubstaff sync run ${context.operationId}: its progress was not recorded (${
					(error as Error)?.message ?? error
				}); the next run reads its days again`
			);
		}
	}

	/**
	 * Fails the step, not to be tried again, when a person cancelled the run: the runtime's undo walk then ends it
	 * cancelled. The cancellation is read from the store now, as the step's own check may answer from a read up to a
	 * second old.
	 */
	private async refuseIfCancelled(context: IOperationStepContext): Promise<void> {
		if (await this.cancelledNow(context)) {
			throw Object.assign(new ConflictException('OPERATION_CANCELED: The Hubstaff sync run was cancelled.'), {
				code: 'OPERATION_CANCELED',
				retryable: false
			});
		}
	}

	/**
	 * Whether a person cancelled the run, read from the store now: the step's own check may answer from a read up to a
	 * second old, and a run cancelled within it ends cancelled, not failed. A store that cannot be read leaves that
	 * check's answer.
	 */
	private async cancelledNow(context: IOperationStepContext): Promise<boolean> {
		try {
			// The runtime's own read: the run's id comes from the runtime, and a step runs with no credential
			const run = await this._operations.findById(context.operationId);
			if (run) {
				return run.state?.cancelRequested === true || run.status === OperationStatus.CANCELED;
			}
		} catch (error) {
			this.logger.warn(
				`Hubstaff sync run ${context.operationId}: its cancellation could not be read (${
					(error as Error)?.message ?? error
				})`
			);
		}
		return context.cancelRequested();
	}

	/**
	 * Refuses a step while sync runs are off for the run's tenant and organization: a run left live when they were
	 * turned off, and resumed, imports nothing. The refusal is not tried again.
	 */
	private async refuseWhileOff(input: IHubstaffSyncRunInput): Promise<void> {
		const on = await this._features.isFeatureEnabledIn(HubstaffFeatures.SYNC_RUNS, {
			tenantId: input.tenantId,
			organizationId: input.organizationId
		});
		if (!on) {
			throw Object.assign(
				new ConflictException(
					'HUBSTAFF_SYNC_RUNS_OFF: Hubstaff sync runs are turned off for this organization; the run imports nothing more.'
				),
				{ code: 'HUBSTAFF_SYNC_RUNS_OFF', retryable: false }
			);
		}
	}

	/**
	 * A run of changes: imports the tasks of some projects (Hubstaff ids) of the run, those it has not imported yet.
	 * They are kept with the run at once: a time window that fails after this is tried again from its start, without
	 * importing these tasks again.
	 */
	private async importTasksOf(
		sourceIds: string[],
		input: IHubstaffSyncRunInput,
		variables: IHubstaffSyncRunVariables,
		token: Awaited<ReturnType<HubstaffService['accessFor']>>,
		checkpoint: () => Promise<void>
	): Promise<void> {
		const done = new Set(variables.taskProjects ?? []);
		const wanted = new Set(sourceIds.map(String));
		const projects = (variables.projects ?? []).filter(
			({ sourceId }) => wanted.has(sourceId) && !done.has(sourceId)
		);
		if (!projects.length) {
			return;
		}
		const tasks = await this._hubstaff.importTasks(
			projects as unknown as IIntegrationMap[],
			input.integrationId,
			input.organizationId,
			token
		);
		addCount(variables, 'task', countOf(tasks));
		variables.taskProjects = [...done, ...projects.map(({ sourceId }) => sourceId)];
		await checkpoint();
	}

	/**
	 * Tells that the run failed when this attempt's failure ends it: not when the step is tried again, not when a
	 * person cancelled the run, and not by a worker that lost the run's lease (the runtime leaves the run to the worker
	 * that holds it). The failure is kept with the run before it is told: a cancel read before that ends the run
	 * cancelled, one asked after it is too late, and the run ends failed, as told. What cannot be kept or told is
	 * logged: the step's own error is the one the run records.
	 */
	private async tellFailed(
		input: IHubstaffSyncRunInput,
		context: IOperationStepContext,
		variables: IHubstaffSyncRunVariables,
		error: unknown
	): Promise<void> {
		try {
			if (
				!isLastAttempt(error, context.attempt) ||
				error instanceof OperationLeaseLostError ||
				(await this.cancelledNow(context))
			) {
				return;
			}
			variables.failureTold = true;
			// A worker that lost the lease cannot keep it, and tells nothing
			await context.checkpointVariables?.();
			await this._events.runEnded(input, context, variables, {
				outcome: HubstaffRunOutcome.FAILED,
				errorCode: errorCodeOf(error)
			});
		} catch (failure) {
			this.logger.warn(
				`The failure of Hubstaff sync run ${context.operationId} was not recorded on the event outbox: ${
					(failure as Error)?.message ?? failure
				}`
			);
		}
	}

	/**
	 * Runs a step's work in the run's scope, with the run's remaining wait budget and a sink for the records it leaves.
	 * After a refusal of Hubstaff ended the run, a step imports nothing; a refusal in this step ends it, keeping what
	 * was imported, and the step completes.
	 */
	private async step(
		input: IHubstaffSyncRunInput,
		context: IOperationStepContext,
		work: (
			variables: IHubstaffSyncRunVariables,
			token: Awaited<ReturnType<HubstaffService['accessFor']>>,
			checkpoint: () => Promise<void>
		) => Promise<void>
	): Promise<void> {
		scopeOf(input);
		const variables = context.variables as IHubstaffSyncRunVariables;
		await this.forgetToldFailure(context, variables);
		// A run that ended early imports nothing more, the feature on or off, and keeps how it ended
		if (variables.outcome) {
			return;
		}
		await this.refuseWhileOff(input);
		// The run's waiting is kept with its progress, so an attempt tried again, or a run resumed, has only what is left
		const waited = variables.waitedMs ?? 0;
		const budget = new HubstaffWaitBudget(Math.max(0, HUBSTAFF_SYNC_WAIT_BUDGET_MS - waited));
		const charge = () => {
			variables.waitedMs = waited + budget.waitedMs;
		};
		// What the step had at its last checkpoint: an attempt that fails is tried again from there
		let kept = structuredClone(variables);
		const checkpoint = async () => {
			charge();
			kept = structuredClone(variables);
			await context.checkpointVariables?.();
		};
		try {
			const token = await this._hubstaff.accessFor(input.integrationId, undefined, budget);
			await this._hubstaff.collectIssues(
				(issue) => addIssue(variables, issue),
				() => work(variables, token, checkpoint)
			);
		} catch (error) {
			const outcome = outcomeOfRefusal(error);
			if (!outcome) {
				// The attempt fails and is tried again from its last checkpoint: what it found since (counts, records left)
				// it finds again, so only its waiting is kept. The last attempt, and one not to be tried again, keep
				// the records they left, which no attempt lists again; their counts stay those of the last checkpoint.
				const left = isLastAttempt(error, context.attempt)
					? { issues: variables.issues, issuesNotListed: variables.issuesNotListed }
					: {};
				restore(variables, withoutUndefined({ ...kept, ...left, waitedMs: waited + budget.waitedMs }));
				await checkpoint().catch(() => undefined);
				await this.tellFailed(input, context, variables, error);
				throw error;
			}
			variables.outcome = outcome;
		} finally {
			charge();
		}
	}
}

/** Whether a step's failure ends its run: the runtime tries it again unless it says not to or no attempt is left. */
export function isLastAttempt(error: unknown, attempt: number): boolean {
	return (error as { retryable?: unknown })?.retryable === false || attempt >= HUBSTAFF_SYNC_STEP_RETRY.maxAttempts;
}

/** The code a failed run's fact names: the error's own, as the runtime records it, or a generic one. */
export function errorCodeOf(error: unknown): string {
	const response = error instanceof HttpException ? error.getResponse() : undefined;
	const code =
		(typeof response === 'object' && response ? (response as { code?: unknown }).code : undefined) ??
		(error as { code?: unknown })?.code;
	return typeof code === 'string' ? code : 'HUBSTAFF_SYNC_STEP_FAILED';
}

/**
 * The scope a run was started in, refused to any other: every read and write of its steps is scoped by the request
 * that drives it, so a run driven from another tenant, or another organization, would import into that one. The step
 * is not tried again: every attempt of a drive runs in the same request's scope, and would be refused the same way.
 *
 * @throws ConflictException `HUBSTAFF_SYNC_SCOPE_MISMATCH`, not to be tried again, when the caller's tenant is not the
 * run's, or the caller names another organization.
 */
export function scopeOf(input: IHubstaffSyncRunInput): void {
	const tenantId = RequestContext.currentTenantId();
	const organizationId = RequestContext.currentOrganizationId();
	if (!input.tenantId || tenantId !== input.tenantId || (organizationId && organizationId !== input.organizationId)) {
		throw Object.assign(
			new ConflictException(
				'HUBSTAFF_SYNC_SCOPE_MISMATCH: a Hubstaff sync run imports only into the organization it was started for; retry or resume it from there.'
			),
			{ code: 'HUBSTAFF_SYNC_SCOPE_MISMATCH', retryable: false }
		);
	}
}

/**
 * How a run ended, read off its status, what its steps recorded and whether a person cancelled it. A run cancelled
 * before it started ends `CANCELED`; one cancelled while it ran stops at its next safe point and ends `COMPENSATED`
 * (it has nothing to undo), with the cancellation on its state.
 */
export function outcomeOf(
	status: OperationStatus,
	variables: IHubstaffSyncRunVariables,
	cancelRequested = false
): HubstaffRunOutcome {
	switch (status) {
		case OperationStatus.COMPLETED:
			return variables.outcome ?? HubstaffRunOutcome.SUCCEEDED;
		case OperationStatus.CANCELED:
			return HubstaffRunOutcome.CANCELLED;
		case OperationStatus.COMPENSATED:
			// A run whose sync was stamped, or whose end facts were written, ended as they tell, whatever failed after
			if (variables.outcome && (variables.outcome === HubstaffRunOutcome.SUCCEEDED || variables.endTold)) {
				return variables.outcome;
			}
			// A failure kept before the cancel was asked is the run's end, as its fact tells
			return cancelRequested && !variables.failureTold ? HubstaffRunOutcome.CANCELLED : HubstaffRunOutcome.FAILED;
		default:
			return HubstaffRunOutcome.FAILED;
	}
}

/** Whether a run reads the tasks of every project: runs started before runs of changes existed do. */
export function isFull(input: Pick<IHubstaffSyncRunInput, 'full'>): boolean {
	return input.full !== false;
}

/**
 * What a run is asked, checked: a Hubstaff organization, whether to run full, and, when given, a range of whole days of
 * at most {@link HUBSTAFF_RUN_MAX_DAYS} days (`start` and `end` go together).
 *
 * @throws BadRequestException naming the first value out of bounds.
 */
export function checkedRunInput(input: IHubstaffRunStartInput): {
	hubstaffOrganizationId: string;
	start?: string;
	end?: string;
	full?: boolean;
} {
	const hubstaffOrganizationId = String(input?.hubstaffOrganizationId ?? '').trim();
	if (!/^\d{1,20}$/.test(hubstaffOrganizationId)) {
		throw new BadRequestException('hubstaffOrganizationId must be the id of a Hubstaff organization');
	}
	if (input?.full !== undefined && typeof input.full !== 'boolean') {
		throw new BadRequestException('full must be true or false');
	}
	const full = input?.full === undefined ? {} : { full: input.full };
	if (isAbsent(input?.start) && isAbsent(input?.end)) {
		return { hubstaffOrganizationId, ...full };
	}
	const start = dayOf(input?.start, 'start');
	const end = dayOf(input?.end, 'end');
	if (start > end) {
		throw new BadRequestException('start must not be after end');
	}
	const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
	if (days > HUBSTAFF_RUN_MAX_DAYS) {
		throw new BadRequestException(`A run imports at most ${HUBSTAFF_RUN_MAX_DAYS} days`);
	}
	return { hubstaffOrganizationId, start, end, ...full };
}

function isAbsent(value: unknown): boolean {
	return value === undefined || value === null || value === '';
}

/** The members of some variables that have a value. */
function withoutUndefined(variables: IHubstaffSyncRunVariables): IHubstaffSyncRunVariables {
	return Object.fromEntries(
		Object.entries(variables).filter(([, value]) => value !== undefined)
	) as IHubstaffSyncRunVariables;
}

/** Puts a step's variables back as they were, in place: the runtime persists the object it handed the step. */
function restore(variables: IHubstaffSyncRunVariables, to: IHubstaffSyncRunVariables): void {
	for (const key of Object.keys(variables)) {
		delete variables[key as keyof IHubstaffSyncRunVariables];
	}
	Object.assign(variables, to);
}

/** A day, `YYYY-MM-DD`, from a day or an ISO date; a day the calendar does not have is refused. */
function dayOf(value: unknown, name: string): string {
	const text = typeof value === 'string' ? value.trim() : '';
	const day =
		/^(\d{4}-\d{2}-\d{2})(T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d)?)?$/.exec(
			text
		)?.[1];
	const at = day ? Date.parse(`${day}T00:00:00Z`) : NaN;
	if (!day || Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day) {
		throw new BadRequestException(`${name} must be a date (YYYY-MM-DD)`);
	}
	return day;
}

/** The day after a day, `YYYY-MM-DD`: the stop of a range read through its last day. */
export function dayAfter(day: string): string {
	return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/**
 * The start of a day in the server's time zone: the activity and screenshot imports format their dates in it, so the
 * day reaches Hubstaff as it was asked.
 */
export function localDayOf(day: string): Date {
	const [year, month, date] = day.split('-').map(Number);
	return new Date(year, month - 1, date);
}

/** The organization a run was started for. */
function organizationOf(operation: Operation): ID | undefined {
	return (operation.input as Partial<IHubstaffSyncRunInput> | null)?.organizationId;
}

/**
 * The key a run is started under, from the key its start was sent with: one per connection (a key sent for two
 * connections starts a run of each), of a length the run's column holds whatever the client's. Nothing for a start sent
 * without one, or with a blank one.
 *
 * @param connectionId The connection the run is of.
 * @param idempotencyKey The key the start was sent with.
 */
export function submissionKeyOf(connectionId: ID, idempotencyKey: string | undefined): string | undefined {
	const key = idempotencyKey?.trim();
	if (!key) {
		return undefined;
	}
	return `hubstaff-sync-start:${connectionId}:${createHash('sha256').update(key).digest('hex')}`;
}

/**
 * Whether a live run is driven by nobody: its lease lapsed, or it was never driven (no lease a minute after it was
 * started).
 */
export function isStranded(
	operation: Pick<Operation, 'status' | 'leaseExpiresAt' | 'createdAt'>,
	now: number
): boolean {
	if (!LIVE_STATUSES.includes(operation.status)) {
		return false;
	}
	if (operation.leaseExpiresAt) {
		return new Date(operation.leaseExpiresAt).getTime() <= now;
	}
	return !operation.createdAt || now - new Date(operation.createdAt).getTime() > HUBSTAFF_RUN_UNDRIVEN_MS;
}

/** The last run of a page, as its cursor names it: when it was started, and its id. */
function cursorOf(cursor: string | undefined): { at: Date; id: string } | undefined {
	if (cursor === undefined || cursor === '') {
		return undefined;
	}
	const [instant, id, ...rest] = cursor.split('~');
	const at = new Date(instant);
	if (Number.isNaN(at.getTime()) || !id || rest.length) {
		throw new BadRequestException('cursor is not one a page of runs answered');
	}
	return { at, id };
}

/** The synced projects, as the imports read them. */
function projectMapsOf(variables: IHubstaffSyncRunVariables): IIntegrationMap[] {
	return (variables.projects ?? []) as unknown as IIntegrationMap[];
}
