import type { ParsedArgs } from '../args/index.ts';
import type { AiddMode } from './types.ts';

/**
 * The mode a run's flags resolve to, the first match winning. The panel asks it about the command it
 * is about to start, so a launch and the run it starts agree on what kind of run it is.
 */
export function selectMode(args: ParsedArgs): AiddMode {
	if (args.directorMode) return 'director';
	if (args.auditMode) return 'audit';
	if (args.interviewMode) return 'interview';
	if (args.todoMode) return 'todo';
	if (args.validateMode || args.checkFeatures || args.checkArtifacts) return 'validate';
	// A directive run executes its supplied prompt verbatim and must not auto-select
	// or claim a feature from the backlog. This covers every custom-prompt surface —
	// `--directive` (recipe skill steps), `--prompt`, and `--skill` (which
	// app.ts compiles into customPrompt) — because compileDirective replaces the
	// entire base prompt, so coding-mode feature selection has nothing to act on.
	if (args.directiveMode || args.customPrompt !== undefined) return 'directive';
	return 'coding';
}
