import { type CSSProperties, type FC, type MouseEvent, type PointerEvent, useMemo, useRef, useState } from 'react';
import {
	Kanban,
	Willow,
	type ColumnConfig,
	type KanbanCard,
	type KanbanInstanceApi,
	type StoreActions
} from '@svar-ui/react-kanban';
import { ID } from '@gauzy/contracts';
import { BoardPerson } from '../../models/board';

/** A card as the board draws it: the model's card with its due date in words. */
export interface TaskBoardCard {
	id: string;
	taskId: ID;
	column: string;
	title: string;
	reference: string | null;
	project: string | null;
	due: string | null;
	overdue: boolean;
	people: BoardPerson[];
	/** The task's estimate, in seconds (null when it has none). */
	estimate: number | null;
	/** The time logged on the task, in seconds (null while unknown). */
	worked: number | null;
	/** [GARD] A small marker on the card (the tasks for AI review), or none. */
	marker?: { label: string; title: string } | null;
}

export interface TaskBoardColumn {
	id: string;
	label: string;
	color: string | null;
	count: number | null;
}

export interface TaskBoardProps {
	columns: TaskBoardColumn[];
	cards: TaskBoardCard[];
	/** Cards drag between the columns (the reader may edit tasks, and the columns are a field a drop can set). */
	editable: boolean;
	/** Whether a card may be dropped into a column (the column of no status takes none). */
	canDrop: (column: string) => boolean;
	onMove: (taskId: ID, column: string) => void;
	onOpen: (taskId: ID) => void;
	/** The words of a card's time line, in the app's language. */
	words: { logged: string; estimate: string };
	/** Seconds as hours in the app's locale: `5,5 h`. */
	hours: (seconds: number) => string;
}

/**
 * The actions of SVAR's own store that change cards or columns without the page knowing: a card added in a column,
 * duplicated or deleted, a column added, deleted or moved, and SVAR's own undo and redo (Ctrl+Z would put a dropped
 * card back on the board while the task keeps its new value). Each is refused: the board changes only through a drop,
 * which the page sends.
 */
const REFUSED_ACTIONS = [
	'add-card',
	'duplicate-card',
	'delete-card',
	'add-column',
	'delete-column',
	'move-column',
	'undo',
	'redo'
] as const;

/**
 * [GARD] How far (px) the pointer may move between press and release for the press to count as a click on a card.
 * The same as SVAR's own drag threshold: a press that moved further started a drag, and its release opens nothing.
 */
const CLICK_SLOP = 4;

/** The most people a card shows before `+N`. */
const PEOPLE_SHOWN = 3;

const styles: Record<string, CSSProperties> = {
	head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 },
	reference: { fontSize: '0.75rem', color: 'var(--text-hint-color)', whiteSpace: 'nowrap' },
	marker: {
		fontSize: '0.625rem',
		fontWeight: 700,
		letterSpacing: '0.04em',
		padding: '1px 5px',
		borderRadius: 4,
		background: 'var(--color-info-transparent-default, rgba(0, 149, 255, 0.12))',
		color: 'var(--color-info-default, #0095ff)',
		whiteSpace: 'nowrap',
		flexShrink: 0
	},
	project: {
		fontSize: '0.6875rem',
		padding: '1px 6px',
		borderRadius: 4,
		background: 'var(--background-basic-color-3)',
		color: 'var(--text-hint-color)',
		overflow: 'hidden',
		textOverflow: 'ellipsis',
		whiteSpace: 'nowrap',
		minWidth: 0
	},
	title: {
		cursor: 'pointer',
		textDecoration: 'none',
		fontWeight: 600,
		lineHeight: 1.35,
		overflowWrap: 'anywhere',
		color: 'var(--text-basic-color)'
	},
	time: { display: 'flex', flexDirection: 'column', gap: 3 },
	timeText: { display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: 'var(--text-hint-color)' },
	timeOver: { color: 'var(--color-danger-default)', fontWeight: 600 },
	bar: { height: 4, borderRadius: 2, background: 'var(--background-basic-color-3)', overflow: 'hidden' },
	foot: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 22 },
	due: { fontSize: '0.75rem', color: 'var(--text-hint-color)', whiteSpace: 'nowrap' },
	overdue: { color: 'var(--color-danger-default)' },
	people: { display: 'inline-flex', alignItems: 'center', marginLeft: 'auto' },
	person: {
		width: 22,
		height: 22,
		marginLeft: -5,
		borderRadius: '50%',
		border: '2px solid var(--background-basic-color-1)',
		background: 'var(--background-basic-color-4)',
		color: 'var(--text-basic-color)',
		fontSize: '0.5625rem',
		fontWeight: 600,
		display: 'inline-flex',
		alignItems: 'center',
		justifyContent: 'center',
		objectFit: 'cover',
		boxSizing: 'content-box',
		textTransform: 'uppercase'
	}
};

/** The estimate and the logged time of a task, with a bar of the share used (red past the estimate). */
const TimeLine: FC<{
	estimate: number | null;
	worked: number | null;
	words: TaskBoardProps['words'];
	hours: TaskBoardProps['hours'];
}> = ({ estimate, worked, words, hours }) => {
	if (!estimate && !worked) return null;
	const over = !!estimate && !!worked && worked > estimate;
	const share = estimate ? Math.min(1, (worked ?? 0) / estimate) : 0;
	return (
		<div style={styles.time} data-test="board-card-time">
			<div style={{ ...styles.timeText, ...(over ? styles.timeOver : {}) }}>
				<span title={words.logged}>⏱ {hours(worked ?? 0)}</span>
				{estimate ? <span title={words.estimate}>/ {hours(estimate)}</span> : null}
			</div>
			{estimate ? (
				<div style={styles.bar}>
					<div
						style={{
							width: `${Math.round(share * 100)}%`,
							height: '100%',
							background: over ? 'var(--color-danger-default)' : 'var(--color-primary-default)'
						}}
					/>
				</div>
			) : null}
		</div>
	);
};

function initialsOf(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? '?').slice(0, 2)).toUpperCase();
}

/** A person's picture, or their initials when they have none or it cannot be shown (another site's policy, gone). */
const Person: FC<{ person: BoardPerson }> = ({ person }) => {
	const [broken, setBroken] = useState(false);
	return person.imageUrl && !broken ? (
		<img
			style={styles.person}
			src={person.imageUrl}
			alt={person.name}
			title={person.name}
			draggable={false}
			onError={() => setBroken(true)}
		/>
	) : (
		<span style={styles.person} title={person.name}>
			{initialsOf(person.name)}
		</span>
	);
};

/**
 * The board layout of a view, drawn by SVAR Kanban (its MIT edition): one column per status (or per value of the
 * view's grouping), each task a card with its reference, title, project, due date and assignees. A card dragged to
 * another column asks the page to set that column's value; a drop the page would not send (the same column, a column
 * that is no record) is refused here, so the card goes back. [GARD] A click anywhere on a card opens the task.
 */
export const TaskBoard: FC<TaskBoardProps> = ({ columns, cards, editable, canDrop, onMove, onOpen, words, hours }) => {
	// The handlers SVAR keeps are registered once: they read the latest props through this.
	const latest = useRef({ cards, canDrop, onMove, onOpen, words, hours });
	latest.current = { cards, canDrop, onMove, onOpen, words, hours };

	const kanbanColumns = useMemo<ColumnConfig[]>(
		() =>
			columns.map((column) => ({
				id: column.id,
				label: column.label,
				// SVAR's "+ add card" would make a card that is no task (nothing creates one): the board adds none.
				addCard: false,
				metadata: { count: column.count },
				summaries: [
					{
						id: 'count',
						calculate: (list: readonly KanbanCard[]) => list.length,
						// The platform's count where more tasks are in the column than the page has read.
						format: (shown: number) =>
							column.count !== null && column.count > shown ? `${shown} / ${column.count}` : String(shown)
					}
				]
			})),
		[columns]
	);
	const kanbanCards = useMemo<KanbanCard[]>(() => cards.map((card) => ({ ...card, label: card.title })), [cards]);

	const init = useMemo(
		() => (api: KanbanInstanceApi) => {
			for (const action of REFUSED_ACTIONS) api.intercept(action, () => false);
			// [GARD] A click on a card opens its task (see `openCard`): SVAR's own selection of the clicked card, which
			// showed nothing, is not kept, so no card stays "selected" between clicks.
			api.intercept('select-card', () => false);
			api.intercept('move-card', (move: StoreActions['move-card']) => {
				const { cards: current, canDrop: allowed, onMove: moved } = latest.current;
				const card = current.find((candidate) => candidate.id === String(move.id));
				const column = move.column === undefined ? undefined : String(move.column);
				// A drop in the card's own column would only reorder it, and the view orders its tasks.
				if (!card || column === undefined || column === card.column || !allowed(column)) return false;
				moved(card.taskId, column);
				return true;
			});
		},
		[]
	);

	const CardContent = useMemo<FC<{ card: KanbanCard }>>(
		() =>
			function TaskBoardCardContent({ card }) {
				const task = card as unknown as TaskBoardCard;
				const open = () => latest.current.onOpen(task.taskId);
				return (
					<>
						{(task.reference || task.project || task.marker) && (
							<div style={styles.head}>
								<span style={styles.reference}>{task.reference}</span>
								{task.marker && (
									<span style={styles.marker} title={task.marker.title} data-test="board-card-marker">
										{task.marker.label}
									</span>
								)}
								{task.project && (
									<span style={styles.project} title={task.project}>
										{task.project}
									</span>
								)}
							</div>
						)}
						<a
							role="link"
							tabIndex={0}
							style={styles.title}
							data-test="board-card-title"
							onKeyDown={(event) => {
								if (event.key === 'Enter') open();
							}}
						>
							{task.title}
						</a>
						<TimeLine
							estimate={task.estimate}
							worked={task.worked}
							words={latest.current.words}
							hours={latest.current.hours}
						/>
						{(task.due || task.people.length > 0) && (
							<div style={styles.foot}>
								{task.due && (
									<span style={{ ...styles.due, ...(task.overdue ? styles.overdue : {}) }}>
										{task.due}
									</span>
								)}
								{task.people.length > 0 && (
									<span style={styles.people}>
										{task.people.slice(0, PEOPLE_SHOWN).map((person) => (
											<Person key={person.id} person={person} />
										))}
										{task.people.length > PEOPLE_SHOWN && (
											<span
												style={styles.person}
												title={task.people
													.slice(PEOPLE_SHOWN)
													.map((person) => person.name)
													.join(', ')}
											>
												+{task.people.length - PEOPLE_SHOWN}
											</span>
										)}
									</span>
								)}
							</div>
						)}
					</>
				);
			},
		[]
	);

	// [GARD] Where the last press on the board was, and whether the pointer then moved past the click slop (a drag).
	const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
	const pressed = (event: PointerEvent<HTMLDivElement>) => {
		press.current = event.button === 0 ? { x: event.clientX, y: event.clientY, dragged: false } : null;
	};
	const pointerMoved = (event: PointerEvent<HTMLDivElement>) => {
		const at = press.current;
		if (!at || at.dragged || !event.buttons) return;
		const dx = event.clientX - at.x;
		const dy = event.clientY - at.y;
		if (dx * dx + dy * dy >= CLICK_SLOP * CLICK_SLOP) at.dragged = true;
	};
	/**
	 * [GARD] One click anywhere on a card opens its task: before, only its title did, and a click elsewhere on the card
	 * only selected it, so a task often took a second click. A press that became a drag opens nothing.
	 */
	const openCard = (event: MouseEvent<HTMLDivElement>) => {
		const dragged = press.current?.dragged ?? false;
		press.current = null;
		if (dragged || event.button !== 0) return;
		const target = event.target as HTMLElement | null;
		const cardEl = target?.closest('[data-kanban-card-id]');
		if (!cardEl || target?.closest('button, input, select, textarea, [role="menu"]')) return;
		// SVAR writes a string id with a leading ":" (a number id as it is): see `setID` of @svar-ui/lib-dom.
		const raw = cardEl.getAttribute('data-kanban-card-id') ?? '';
		const id = raw.startsWith(':') ? raw.slice(1) : raw;
		const card = latest.current.cards.find((candidate) => candidate.id === id);
		if (card) latest.current.onOpen(card.taskId);
	};

	return (
		<Willow fonts={false}>
			{/* Themed by the host component's styles (SVAR's variables, from the Nebular theme in use). */}
			<div
				className="gz-task-board"
				data-test="task-board"
				onPointerDownCapture={pressed}
				onPointerMoveCapture={pointerMoved}
				onClickCapture={openCard}
			>
				<Kanban
					cards={kanbanCards}
					columns={kanbanColumns}
					readonly={!editable}
					history={false}
					cardContent={CardContent}
					init={init}
				/>
			</div>
		</Willow>
	);
};
