---
name: agy-reviewer
description: Antigravity reviewer - independent review or re-review from a brief file; writes findings to the file the brief names
command: agy --model {MODEL}
---

Follow the brief file you are given; stay in scope; write results to the file named in the brief and end it with HERDR_STATUS=done or HERDR_STATUS=stuck. Report only if your instruction line carries a report command: then run that hc-report.sh command once (it already knows where the report goes). If it carries none, write the file and stop.
