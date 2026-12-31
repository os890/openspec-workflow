# Test scripts and the proxy `tools/run-tests.sh`

The OpenSpec dashboard knows one script only: [run-tests.sh](run-tests.sh). It runs the project's test script and prints
when the tests started and ended, a line for every minute without output, and the exit code. The project's script needs to
know nothing of the dashboard.

**Setup:** copy it to `tools/run-tests.sh` (executable, unchanged; a newer version replaces it) and let the gate go
through it:

```yaml
localCi:
  gate: ./tools/run-tests.sh --prepare './test.sh --build' -- ./test.sh
```

- `--prepare` is optional: a command that builds what the tests need. It is no test time. Without it, building inside the
  test script counts as test time.
- **Sessions use it too**, for the affected tests as well: `./tools/run-tests.sh -- cargo test parser`. When you filter
  the output or write it to a file, keep its lines and the exit code:
  `./tools/run-tests.sh -- ./test.sh > "$log" 2>&1; rc=$?; grep '^## tests ' "$log"; tail -20 "$log"; exit $rc`.
- Output and exit code are those of the test script. The proxy cannot correct a script that reports a wrong result.

**What the project's test script has to do itself:**

- **The exit code is the result.** 0 only when everything passed and everything ran (e.g. compare the number of checks
  with the expected one).
- **Say what failed:** a line `FAILED: <what>` for each reason. The failure report shows these lines, and two gates that
  fail for the same reason are recognised by them. Test runners that name the failed test are fine as they are.
- **Search for errors exactly.** A script that searches its output for errors leaves out the lines of passed checks and
  the exact messages that a test provokes on purpose, and checks that those appear. Try it with a real error, too.
- **Print results as they come**, not all of them at the end.
- **Do not depend on speed:** wait for a condition with a generous limit, never for a fixed time, and check no durations.
  Gates and other work run side by side, so the machine is slower at times.

**A changed gate script runs completely once before the milestone is handed over**, with the gate's own command and
through the proxy. This is the one exception to "never run the full gate yourself": the affected tests say nothing about
the script around them. The proxy records the green run, and the dashboard warns in the review when it is missing.
