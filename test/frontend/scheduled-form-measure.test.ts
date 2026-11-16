import { expect, test } from 'bun:test';

import { readFile } from 'node:fs/promises';

const source = (path: string) => readFile(path, 'utf8');

test('Scheduled forms inherit the page rail and keep an exit beside the commit action', async () => {
	const [actions, form, measure, page, scopeSafety, section] = await Promise.all([
		source('frontend/src/pages/scheduled/ScheduledFormActions.tsx'),
		source('frontend/src/pages/scheduled/ScheduledTaskForm.tsx'),
		source('frontend/src/pages/scheduled/scheduledFormMeasure.ts'),
		source('frontend/src/pages/scheduled/ScheduledPage.tsx'),
		source('frontend/src/pages/scheduled/ScheduledScopeSafetySections.tsx'),
		source('frontend/src/pages/scheduled/ScheduledFormSection.tsx'),
	]);

	expect(page).toContain('const PAGE_RAIL = pageRailByContentType.catalog;');
	expect(page).toContain('<PageRail className="page-reveal space-y-5" rail={PAGE_RAIL}>');
	expect(page).toContain('rail={PAGE_RAIL}');
	expect(form).toContain('<Card className="space-y-3" variant="panel">');
	expect(form).not.toContain('scheduledFormCardMeasureClass');
	expect(measure).not.toContain('scheduledFormCardMeasureClass');
	expect(measure).not.toContain('scheduledFormRowMeasureClass');
	expect(section).toContain('className="space-y-3 border-t border-border pt-4"');
	expect(scopeSafety).toContain('<div className="space-y-4">');
	expect(actions).toContain(
		'className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-4"',
	);
	expect(measure).not.toContain('scheduledFormSingleColumnMeasureClass');
	expect(form).toContain(
		'className={`grid gap-3 sm:grid-cols-2 ${scheduledFormTwoColumnMeasureClass}`}',
	);
	expect(actions).toContain('Cancel');
	expect(actions).toContain('onCancel');
	expect(form).not.toContain('<ScheduledFormSection title="Actions">');
});

test('Scheduled form placement, safety copy and paused Next state follow the 11-02 sweep fixes', async () => {
	const [page, safety, card] = await Promise.all([
		source('frontend/src/pages/scheduled/ScheduledPage.tsx'),
		source('frontend/src/pages/scheduled/ScheduledSafetyFields.tsx'),
		source('frontend/src/pages/scheduled/ScheduledTaskCard.tsx'),
	]);
	// The form sits on the bounded 80rem rail with no card cap (scheduled-tasks #34;
	// remediation-20261105-scheduled-new-design-sweep-p2 clause 1).
	expect(page).toContain('className="scheduled-content-reveal max-w-[80rem]"');
	// Every target type explains unattended changes, and the launch target says what an unset
	// target resolves to (scheduled-new clause 3).
	// One line each in the ~458px safety column at 1440, so Save and its reason stay in the
	// 1440x900 viewport (Roger #53728, scheduled-tasks #34).
	expect(safety).toContain("'Lets it change project files with no one watching.'");
	expect(safety).toContain("'Lets it change files under the applications root unattended.'");
	expect(safety).not.toContain('You confirm it in a second step.');
	// Project tasks resolve per project; an applications-root task has no project and takes the
	// configured default (Morticia #53699).
	expect(safety).toContain("'If unset, each project uses its own launch target.'");
	expect(safety).toContain("'If unset, the configured default launch target is used.'");
	expect(safety).not.toContain('hint="If unset');
	// The consent sits under the toggle that asks for it (scheduled-edit clause 1).
	// It shares one cell with its toggle, so the safety section takes one grid row (Roger #53728).
	const stack = safety.indexOf('<div className="space-y-3">');
	expect(stack).toBeGreaterThan(-1);
	expect(safety.indexOf('label="Allow changes without an operator present"')).toBeGreaterThan(
		stack,
	);
	expect(safety.indexOf('aria-required="true"')).toBeGreaterThan(
		safety.indexOf('label="Allow changes without an operator present"'),
	);
	expect(safety).not.toContain('sm:col-start-2');
	// A paused task never shows a live countdown (scheduled-paused clause 1).
	expect(card).toContain('Not scheduled while paused');
	expect(card).toContain("paused={task.state === 'paused'}");
});

test('Scheduled keeps its commit row in the 1440x900 viewport by giving Preview the cell beside Timezone', async () => {
	const fields = await source('frontend/src/pages/scheduled/ScheduleFields.tsx');
	// Preview fills the empty cell beside Timezone for every non-weekly builder, in #34's order
	// (Cadence, schedule field, Timezone, Preview); weekly keeps it after its Weekdays. Its own row
	// pushed Save and its reason below the 1440x900 fold (Roger #53728).
	const timezone = fields.indexOf('label="Timezone"');
	const inGrid = fields.indexOf("{draft.builder === 'weekly' ? null : previewButton}");
	const weekdays = fields.indexOf("{draft.builder === 'weekly' && (");
	const afterWeekdays = fields.indexOf("{draft.builder === 'weekly' ? previewButton : null}");
	expect(timezone).toBeGreaterThan(-1);
	expect(inGrid).toBeGreaterThan(timezone);
	expect(weekdays).toBeGreaterThan(inGrid);
	expect(afterWeekdays).toBeGreaterThan(weekdays);
	// Bottom-aligned only beside Timezone; in weekly's lower grid it stays level with the results
	// panel it opens, as on main (the 739e3dc1 preview frame showed it dropped below them).
	expect(fields).toContain(
		"draft.builder === 'weekly' ? 'justify-self-start' : 'justify-self-start sm:self-end'",
	);
});
