import { type FC, type MouseEvent, type PointerEvent, useCallback, useEffect, useMemo, useRef } from 'react';
import { Gantt, Willow, type IApi, type IColumnConfig } from '@svar-ui/react-gantt';
import { Locale } from '@svar-ui/react-core';
import { GanttTreeTask, GanttZoom } from '../../models/gantt';
import { GANTT_LOCALE_PL } from './gantt-locale-pl';

/** A command of the page to the chart: scroll to a day, fold or unfold every group. `seq` makes each one new. */
export type GanttCommand =
	| { seq: number; kind: 'scroll'; date: Date }
	| { seq: number; kind: 'fold'; open: boolean };

export interface GanttChartProps {
	tasks: GanttTreeTask[];
	/** The days drawn: the first, and the day after the last. */
	start: Date;
	end: Date;
	zoom: GanttZoom;
	editable: boolean;
	/** Polish words for SVAR (null: SVAR's English). */
	polish: boolean;
	/** The header's words. */
	taskColumn: string;
	weekLabel: (weekStart: Date, compact: boolean) => string;
	monthLabel: (date: Date) => string;
	dayLabel: (date: Date) => string;
	/** The classes of a day column: weekend, sprint band, today (SVAR's `highlightTime`, MIT). */
	dayClass: (date: Date) => string;
	command: GanttCommand | null;
	onOpen: (taskId: string) => void;
	/** A bar moved or stretched: its new first and day after the last. */
	onReschedule: (taskId: string, start: Date, end: Date) => void;
}

const NO_LINKS: never[] = [];

/**
 * The width of the tasks' titles on the left: narrow, the chart takes the rest. SVAR shows the titles alone (no bars)
 * once its own width is 650px or less (its "compact mode"); `.gz-gantt` keeps a min-width above that (see the SCSS).
 */
const GRID_WIDTH = 280;

/** How wide a day is, and the header's lines, per zoom. */
const ZOOM: Record<GanttZoom, { cellWidth: number; rows: Array<'month' | 'week' | 'day'> }> = {
	day: { cellWidth: 44, rows: ['week', 'day'] },
	week: { cellWidth: 22, rows: ['month', 'week', 'day'] },
	month: { cellWidth: 7, rows: ['month', 'week'] }
};

/** A bar's content: the task's title on the colour of its status (or a group's summary). */
const BarContent: FC<{ data: GanttTreeTask }> = ({ data }) => (
	<div
		title={data.tooltip ?? data.text}
		className={[
			'gz-gantt-bar',
			data.type === 'summary' ? 'gz-gantt-summary' : `gz-tone-${data.tone ?? 'basic'}`,
			data.overdue ? 'gz-overdue' : '',
			data.fromSprint ? 'gz-from-sprint' : '',
			data.invalid ? 'gz-invalid' : ''
		]
			.filter(Boolean)
			.join(' ')}
	>
		{data.type === 'summary' ? '' : <span className="gz-gantt-bar__label">{data.text}</span>}
	</div>
);

/**
 * [GARD] The Harmonogram chart: SVAR React Gantt (MIT core) with the page's rows — a summary row per project or person,
 * its tasks under it. Read only but for the bars' days: links, the editor, progress, new and deleted tasks are refused.
 * The sprints are shaded day by day (`highlightTime`) and named in the header's week row; today is a shaded column.
 */
export const GanttChart: FC<GanttChartProps> = (props) => {
	const { tasks, start, end, zoom, editable, polish, command } = props;
	const api = useRef<IApi | null>(null);
	// SVAR keeps the handlers it was given at init: they read the latest props through this.
	const latest = useRef(props);
	latest.current = props;
	const pressed = useRef<{ x: number; y: number } | null>(null);

	const scales = useMemo(
		() =>
			ZOOM[zoom].rows.map((unit) => ({
				unit,
				step: 1,
				format: (date: Date) =>
					unit === 'week'
						? latest.current.weekLabel(date, zoom === 'month')
						: unit === 'month'
							? latest.current.monthLabel(date)
							: zoom === 'day'
								? latest.current.dayLabel(date)
								: String(date.getDate()),
				css: (date: Date) => (unit === 'day' ? latest.current.dayClass(date) : '')
			})),
		[zoom]
	);

	const columns = useMemo<IColumnConfig[]>(
		() => [{ id: 'text', header: props.taskColumn, width: GRID_WIDTH }],
		[props.taskColumn]
	);

	// Stable for SVAR: a new function (or array) given to it at each render would build its store anew.
	const highlightTime = useCallback(
		(date: Date, unit: string) => (unit === 'day' ? latest.current.dayClass(date) : ''),
		[]
	);
	const init = useCallback((gantt: IApi) => {
		api.current = gantt;
		// Only the days of a task change here: everything else is refused.
		for (const action of ['add-link', 'show-editor', 'add-task', 'delete-task', 'copy-task', 'move-task', 'indent-task', 'split-task']) {
			gantt.intercept(action as never, () => false);
		}
		gantt.intercept('drag-task', (ev: { id: string }) => latest.current.editable && !String(ev.id).startsWith('g:'));
		gantt.intercept('update-task', (ev: { id: string; task: Record<string, unknown>; eventSource?: string }) => {
			if (String(ev.id).startsWith('g:')) return ev.eventSource !== 'drag' && ev.task['start'] === undefined;
			// The progress handle is hidden; a change of it (or of anything but the days) is not taken.
			return ev.task['progress'] === undefined || ev.task['start'] !== undefined || ev.task['end'] !== undefined;
		});
		gantt.on('update-task', (ev: { id: string; task: { start?: Date; end?: Date }; inProgress?: boolean }) => {
			if (ev.inProgress || String(ev.id).startsWith('g:')) return;
			if (!ev.task.start && !ev.task.end) return;
			const row = gantt.getTask(ev.id) as GanttTreeTask | undefined;
			if (row?.taskId && row.start && row.end) latest.current.onReschedule(row.taskId, row.start, row.end);
		});
	}, []);

	useEffect(() => {
		const gantt = api.current;
		if (!gantt || !command) return;
		if (command.kind === 'scroll') gantt.exec('scroll-chart', { date: command.date });
		else
			for (const task of latest.current.tasks)
				if (task.type === 'summary') gantt.exec('open-task', { id: task.id, mode: command.open });
	}, [command]);

	// A click on a task's bar or row opens the task; not the end of a drag, nor a click on a group or a fold arrow.
	const down = (event: PointerEvent) => {
		pressed.current = { x: event.clientX, y: event.clientY };
	};
	const click = (event: MouseEvent) => {
		const from = pressed.current;
		pressed.current = null;
		if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > 4) return;
		const target = event.target as HTMLElement;
		if (target.closest('.wx-toggle-icon, .wx-toggle-placeholder')) return;
		const holder = target.closest('[data-id], [data-row-id]') as HTMLElement | null;
		// SVAR writes a string id with a leading colon (`:p1|t7`).
		const id = (holder?.getAttribute('data-id') ?? holder?.getAttribute('data-row-id') ?? '').replace(/^:/, '');
		const row = latest.current.tasks.find((task) => task.id === id);
		if (row?.taskId) latest.current.onOpen(row.taskId);
	};

	const gantt = (
		<Gantt
			tasks={tasks as never}
			links={NO_LINKS}
			start={start}
			end={end}
			scales={scales as never}
			lengthUnit="day"
			durationUnit="day"
			cellWidth={ZOOM[zoom].cellWidth}
			cellHeight={34}
			scaleHeight={ZOOM[zoom].rows.length === 3 ? 24 : 30}
			columns={columns}
			readonly={!editable}
			unscheduledTasks
			taskTemplate={BarContent as never}
			highlightTime={highlightTime}
			init={init}
			// The grid as wide as its one column (SVAR's own default is 440px); not in SVAR's types, taken by its store.
			{...({ gridWidth: GRID_WIDTH } as object)}
		/>
	);

	return (
		<Willow fonts={false}>
			<div
				className={`gz-gantt gz-gantt--${zoom}${editable ? ' gz-gantt--editable' : ''}`}
				data-test="gantt-chart"
				onPointerDownCapture={down}
				onClickCapture={click}
			>
				{polish ? <Locale words={GANTT_LOCALE_PL}>{gantt}</Locale> : gantt}
			</div>
		</Willow>
	);
};
