/**
 * Where advisory output lives by default (Phillip #11020): both the weekly full audit and the daily
 * lockfile sweep write into D:\infra\advisories, so the record of what was swept and audited when
 * stays in git beside the infrastructure it describes. D:\infra's owner commits it. Each script
 * still takes a flag to write elsewhere.
 */
export const ADVISORIES_DIR = 'D:\\infra\\advisories';

/** advisory-audit.ts's default --out: its report, history, runs and weekly summary. */
export const ADVISORY_AUDIT_OUT = ADVISORIES_DIR;

/** advisory-sweep.ts's default --sweeps-file: the daily sweep's one row per run. */
export const ADVISORY_SWEEPS_FILE = `${ADVISORIES_DIR}\\daily-sweeps.md`;
