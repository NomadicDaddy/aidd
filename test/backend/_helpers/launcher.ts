import type { RunLauncher } from 'aidd-shared/contracts/launcher';

/** The launcher a test's direct service call names, as a caller would on a launch route. */
export const TEST_LAUNCHER: RunLauncher = { label: 'test', source: 'caller' };
