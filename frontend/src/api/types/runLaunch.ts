import type { SkillExecutionIntent } from 'aidd-shared/skill-execution-intent';

import type { LaunchTargetValue } from './launchDefaults.ts';
import type { RunMode } from './runs.ts';
import type { BackendInputName } from './skills.ts';

// The bodies the panel sends to the run launch routes. The panel adds its launcher name when it
// sends them (api/runs.ts), so a caller building one never chooses it.

export interface RunLaunchRequest {
	auditAll?: boolean;
	auditFindings?: boolean;
	auditFindingsSource?: string;
	auditNames?: string[];
	backend?: BackendInputName;
	checkArtifacts?: boolean;
	execBackend?: BackendInputName;
	execModel?: string;
	extraArgs?: string;
	feature?: string;
	filterBy?: string;
	filterValue?: string;
	ignoreRest?: boolean;
	interview?: boolean;
	maxIterations?: number;
	mode?: RunMode;
	model?: string;
	overseerBackend?: BackendInputName;
	overseerModel?: string;
	pipelineSessionId?: string;
	projectDir: string;
	prompt?: string;
	reasoningEffort?: string;
	secondaryBackend?: BackendInputName;
	secondaryModel?: string;
	simulation?: boolean;
	validate?: boolean;
}

export interface DirectiveRunLaunchRequest extends LaunchTargetValue {
	executionIntent: SkillExecutionIntent;
	ignoreRest?: boolean;
	projectDir: string;
	prompt: string;
}
