#!/bin/sh
# aidd: a no-project scheduled run may update refs only in its own repository (#65722).
#
# Registered for every git process such a run starts as a config-defined reference-transaction
# hook (hook.aiddguard.*, through GIT_CONFIG_COUNT; shell-wide-root-env.ts). Config-defined hooks
# run beside a repository's own hooks, so its core.hooksPath (the leak guard, say) still applies.
# Git calls this before each branch, tag or HEAD update; a non-zero exit in the "prepared" state
# aborts the whole update.
[ "$1" = prepared ] || exit 0
here=$(git rev-parse --absolute-git-dir 2>/dev/null </dev/null)
[ -n "$AIDD_OWN_GIT_DIR" ] && [ "$here" = "$AIDD_OWN_GIT_DIR" ] && exit 0
echo "aidd: refused a ref update in ${here:-an unknown repository}; a scheduled run with no project may write only its own repository's history" >&2
exit 1
