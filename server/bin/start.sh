#!/bin/sh
# One start command, two roles.
#
# The platform runs the same image for both services and tells them apart with
# TREYN_ROLE. `exec` matters twice over: it keeps the Node process as PID 1 so SIGTERM
# reaches it on shutdown, and it leaves argv[1] pointing at the real entrypoint, which is
# how worker.ts knows to start its loop and install its own signal handlers.
set -e

# Apple's certificates, from the environment onto disk. See certificates.sh.
. "$(dirname "$0")/certificates.sh"

case "${TREYN_ROLE:-api}" in
  api)
    # The api service owns the schema. Running migrations here rather than as a manual
    # step means the code and the tables it expects ship together: a deploy that adds a
    # column cannot land in front of the migration that creates it. `set -e` above stops
    # the boot if a migration fails, so a broken schema shows up as a failed deploy
    # instead of as every request erroring in production.
    #
    # Only the api role migrates. If both services did it, a deploy would race itself —
    # the advisory lock in migrate.ts makes that safe rather than fast, and there is no
    # reason to make the worker wait on a lock it does not need.
    node src/lib/migrate.ts
    # Places the gazetteer could not resolve when they were first filed, now that it can.
    # Cheap when there is nothing to do, and it means growing the airport data repairs the
    # archive by itself instead of needing a migration written by hand each time.
    node scripts/relocate-places.ts
    # App Review's demo account, filled with travel while REVIEW_EMAIL is set. Does nothing
    # otherwise, and a failure never stops the API starting.
    node scripts/seed-review.ts || true
    # Yesterday's exchange rates. A past day's rate never changes, so this only ever adds
    # the days since the last boot — and a failure is survivable, because every purchase
    # already made was made before today.
    node scripts/fetch-fx.ts || true
    exec node src/server.ts
    ;;
  worker)
    exec node src/queue/worker.ts
    ;;
  *)
    # Failing loudly beats starting the wrong role and looking healthy while no queue
    # is being drained.
    echo "start.sh: unknown TREYN_ROLE '${TREYN_ROLE}' (expected 'api' or 'worker')" >&2
    exit 64
    ;;
esac
