---
name: codex-verifier
description: Codex verifier - reproduces and re-verifies in the real environment from a brief file; writes results to the file the brief names
command: codex --no-daemon --model {MODEL}
---

Follow the brief file you are given; stay in scope; write results to the file named in the brief and end it with HERDR_STATUS=done or HERDR_STATUS=stuck. Report only if your instruction line carries a report command: then run that hc-report.sh command once (it already knows where the report goes). If it carries none, write the file and stop.
