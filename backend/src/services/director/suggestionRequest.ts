import { buildSuggestionPrompt } from 'aidd-shared/contracts/director';
import { filterSuggestedArgs } from 'aidd-shared/contracts/director-suggested-args';

import type { suggestions } from '../../db/schema.ts';
import type { RunLaunchRequest } from '../../types.ts';

// Parses the persisted suggestedArgs JSON string into a flat string map. The director
// stores args as JSON (see DirectorSuggestionRecord.suggestedArgs); a malformed or
// non-object value yields an empty map so launch falls back to a plain prompt run.
// The targeting allowlist is applied again here, at the point the args become recipe
// parameters, so a row stored before the normalizer filtered them cannot reach a shell step.
export function parseSuggestedArgs(value: null | string): Record<string, string> {
	if (!value) return {};
	try {
		const parsed: unknown = JSON.parse(value);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		return filterSuggestedArgs(parsed as Record<string, unknown>);
	} catch {
		return {};
	}
}

// Turns a suggestion into a targeted run: when the suggestion carries structured args
// (a specific finding/feature id, or an audit sweep) those map onto first-class
// RunLaunchRequest fields so the run operates on exactly that artifact instead of a
// generic project-wide coding prompt. The prompt still carries the title/description/
// reasoning for the agent's context.
export function buildSuggestionRunLaunchRequest(
	suggestion: typeof suggestions.$inferSelect,
	projectDir: string,
): RunLaunchRequest {
	const args = parseSuggestedArgs(suggestion.suggestedArgs);
	const request: RunLaunchRequest = {
		projectDir,
		prompt: buildSuggestionPrompt(suggestion),
	};
	if (args.filterBy) request.filterBy = args.filterBy;
	if (args.filterValue) request.filterValue = args.filterValue;
	if (args.feature) request.feature = args.feature;
	if (args.auditAll === 'true') request.auditAll = true;
	if (args.auditNames) {
		const names = args.auditNames
			.split(',')
			.map((name) => name.trim())
			.filter(Boolean);
		if (names.length > 0) request.auditNames = names;
	}
	// audit-maintenance suggestions refresh audit reports; everything else targets a
	// specific finding/feature via coding mode (which honors --feature/--filter*).
	request.mode = request.auditAll || request.auditNames !== undefined ? 'audit' : 'coding';
	return request;
}
