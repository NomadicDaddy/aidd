import type {
	ScheduledTaskExecution,
	ScheduledTaskProjectScope,
	ScheduledTaskSchedule,
} from 'aidd-shared/contracts/scheduled-tasks';

import { formatZonedDate } from './formatters.ts';

const HOURLY_STEP_EXPRESSION = /^(\d{1,2}) \*\/(\d{1,2}) \* \* \*$/;

export function projectScopeLabel(scope: ScheduledTaskProjectScope, count: number): string {
	if (scope === 'none') return 'no project';
	if (scope === 'all') return 'all projects';
	return `${count} project${count === 1 ? '' : 's'}`;
}

// A cadence in one line, for surfaces that show a task without letting anyone edit it. The cron
// expression is printed as written: it is what the operator typed, and translating it into prose
// would say less than the expression does.
export function scheduleSummary(schedule: ScheduledTaskSchedule): string {
	if (schedule.kind === 'cron') return `${schedule.expression} · ${schedule.timezone}`;
	return `Once at ${formatZonedDate(schedule.runAt, schedule.timezone)}`;
}

/**
 * A plain-language reading of a cron expression, for the shapes it can state exactly: an hourly
 * step, a daily time and a fixed date each year. Anything else returns null, so a surface shows the
 * raw expression alone rather than a reading that says less than it does.
 */
export function advancedScheduleDescription(expression: string): null | string {
	const trimmed = expression.trim();
	return (
		hourlyStepDescription(trimmed) ?? dailyDescription(trimmed) ?? yearlyDescription(trimmed)
	);
}

function hourlyStepDescription(expression: string): null | string {
	const match = HOURLY_STEP_EXPRESSION.exec(expression);
	if (!match) return null;
	const minute = Number(match[1]);
	const interval = Number(match[2]);
	if (minute > 59 || interval < 1 || interval > 24) return null;
	return `Every ${interval} hour${interval === 1 ? '' : 's'}, ${minutePastHourPhrase(minute)}.`;
}

/** `on the hour`, or how many minutes past it. */
function minutePastHourPhrase(minute: number): string {
	return minute === 0
		? 'on the hour'
		: `at ${minute} minute${minute === 1 ? '' : 's'} past the hour`;
}

const DAILY_EXPRESSION = /^(\d{1,2}) (\d{1,2}) \* \* \*$/;
const YEARLY_EXPRESSION = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) (\d{1,2}) \*$/;
const MONTH_NAMES = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
] as const;

/** `HH:MM` on the 24-hour clock the expression is written in, or null when out of range. */
function clockTime(minuteField: string | undefined, hourField: string | undefined): null | string {
	const minute = Number(minuteField);
	const hour = Number(hourField);
	if (minute > 59 || hour > 23) return null;
	return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function dailyDescription(expression: string): null | string {
	const match = DAILY_EXPRESSION.exec(expression);
	const time = match ? clockTime(match[1], match[2]) : null;
	return time === null ? null : `Every day at ${time}.`;
}

function yearlyDescription(expression: string): null | string {
	const match = YEARLY_EXPRESSION.exec(expression);
	if (!match) return null;
	const time = clockTime(match[1], match[2]);
	const day = Number(match[3]);
	const month = MONTH_NAMES[Number(match[4]) - 1];
	if (time === null || month === undefined || day < 1 || day > 31) return null;
	return `Every year on ${day} ${month} at ${time}.`;
}

export function nextRunLabel(nextRunAt: null | number, timezone: string): string {
	return nextRunAt === null ? 'No future occurrence' : formatZonedDate(nextRunAt, timezone);
}

// An empty path list means something different under each scope, so the occurrence's own snapshot
// decides: a no-project task that ran exactly as designed must not read as a discovery failure.
export function occurrenceProjectsLabel(
	execution: Pick<ScheduledTaskExecution, 'projectPaths' | 'projectScope'>,
): string {
	if (execution.projectScope === 'none') return 'No project. Ran once.';
	if (execution.projectPaths.length === 0) return 'No projects were available.';
	return execution.projectPaths.join(', ');
}
