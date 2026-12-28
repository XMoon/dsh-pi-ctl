# Interaction reference

This manual carries the complete live Question/Approval protocol, cross-process `interaction`
commands, and scoped SystemPrompt/MCP contributions. See `SKILL.md` for global rules and the
exit-code table.

## Live Question and Approval interaction

Start a retained process for one explicitly chosen Session:

```sh
dsh-pi-ctl session interact "$SID" --questions --approvals
# Alternative: submit one authorized initial prompt and keep the process open.
dsh-pi-ctl session interact "$SID" --questions 'Continue the requested task'
```

Enable only the callback types you intend to handle, or request a scoped
contribution (below). Omit text/attachments to hold without submitting.
Initial text, repeatable `--attachment` and mutually exclusive
`--queue`/`--steer` follow send; modes require an initial prompt.
There is no `--stdin` prompt option or subsequent prompt input frame.

1. Use a subprocess/agent tool with persistent writable stdin and readable
   stdout/stderr. Keep it alive, drain both outputs, and parse stdout one
   JSON object per line. Do not use an input-only pipe, heredoc or a one-shot
   execution that immediately closes stdin. If no bidirectional process
   control is available, report the limitation; do not simulate answers with send.
2. Handle `delivery` frames immediately, even before `ready`. Ready identifies
   the acquired Session/Host/generation, not prompt acceptance or projection
   readiness. Match the exact `sessionId` and local `deliveryId` in this process.
   The official `callId` may be absent; a timed delivery does not itself prove
   whether the Question is continued.
3. Obtain the required user decision, then write one valid JSON object plus a
   newline to that same process's stdin. For example, a Question delivery and
   the corresponding authorized response (illustrative IDs; never copy them):

   ```json
   {"type":"delivery","kind":"question","sessionId":"session-example","deliveryId":"delivery-example","questions":[{"id":"q1","question":"Proceed?","options":[{"label":"Proceed"},{"label":"Cancel"}],"multiSelect":false}]}
   ```

   Write only the response to stdin, using the actual live IDs and option labels:

   ```json
   {"type":"question-answer","deliveryId":"delivery-example","answers":[{"id":"q1","selected":["Proceed"]}]}
   ```

   Each answer uses the original question ID once and exact offered labels
   (not indexes); honor multiSelect and optional string `custom` feedback.
   For approval-intent Questions explicitly select the offered approve/reject
   label, never `always` or custom bypass. For plan-review use an explicitly
   authorized offered choice or nonblank revision feedback, not approval plus
   feedback. An independent Approval uses the actual Approval delivery ID:

   ```json
   {"type":"approval-response","deliveryId":"approval-example","outcome":"rejected"}
   ```

   Only `allowed-once` or `rejected` are accepted; neither grant permanent
   permission nor fabricate a decision. Use the exact toolName/reason and
   question/intent when asking the user.
4. `answer-supplied` is local delivery, NOT a Host ACK. Observe actual follow
   events/history for settlement. `revoked` invalidates that ID;
   `answer-refused` with CTL_INVALID_ANSWER permits correcting a still-live
   offer, CTL_DELIVERY_UNAVAILABLE means do not reuse the ID. `input-error`
   means malformed/unsupported input, not a Host rejection. A fresh delivery
   requires its own ID even if callId is unchanged. Never replay across processes.
5. Keep the initial `request-id` (mint only) and full `prompt-result.result`
   separately from the final `end`/`error`. Accepted keeps the process open;
   any non-accepted prompt result terminates it. If stdout fails and an
   initial prompt result is obtained, read that full original JSON from stderr
   (including explicit failures and requestId when supplied). Unknown is exit 3
   even on interruption/output failure. Without a signal, rejected/not-dispatched
   exits 1, stale/unavailable exits 4, and accepted plus stream failure exits 4
   without changing the acceptance fact.
   Resolve an unknown ordinary prompt by its original ID, never resubmit it.
6. When no longer needed, write `{"type":"close"}` plus newline or close stdin,
   then collect the terminal result and exit status. Close/EOF normally exit 0;
   A graceful SIGINT/SIGTERM detaches locally, not cancels Host work; on Windows use console Ctrl+C or close/EOF, not forced process termination. The process does not
   exit merely because the Session is idle. Never infer that all pending
   Questions/Approvals will be delivered; another Client may own them.

## Cross-process live-query interaction (`interaction`)

Use the top-level `interaction` commands for a copyable opaque `ref` without
holding a live-interaction process open. They use SDK live-query mode and do
not change `session interact` or its default callbacks mode:

```sh
dsh-pi-ctl --json interaction list "$SID" --wait-ms 5000
dsh-pi-ctl --json interaction answer "$REF_JSON" '{"answers":[{"id":"q1","selected":["Proceed"]}]}' --wait-ms 5000
dsh-pi-ctl --json interaction approve "$REF_JSON" allowed-once --wait-ms 5000
```

- `interaction list` returns only the SDK's `completeness: "observed-only"`
  snapshot. Each copyable `ref` carries `scopeId`, `instanceId`, `sessionId`,
  `kind`, `eventId` and optional `callId`; it never contains `clientId`, Cookie
  or other private fields. It is not a complete enumeration, and an empty
  `interactions` array does not prove there is no pending interaction.
- `answer` requires exactly `{"answers":[{"id":"<questionId>","selected":["<offered label>"],"custom":"..."}]}`
  (`custom` optional). `ref` and answers are strictly validated before attach
  and forwarded unchanged; never invent `callId`. `approve` accepts only
  `allowed-once` or `rejected`, never `always`. The reference's
  `scopeId`/`instanceId` are enforced as the attach target identity.
- `answer`/`approve` first wait up to `--wait-ms` (default 5000) for the SDK to
  observe pending interactions, then call the authoritative SDK respond method.
  A reference not found in the snapshot is still decided by the SDK, not
  fabricated locally.
- `acknowledged-unconfirmed` (exit 0) means the Host acknowledged
  `$events/result`, NOT a winner guarantee. Verify settlement with
  `session status`, `session read` or `session follow`. `not-observed` and
  `revoked` exit 1; `unknown` exits 3 and must never be retried. Missing
  live-query SDK methods return `CTL_SDK_CAPABILITY` (exit 4).
- These commands do not close full X1 passive enumeration or a strong winner
  receipt, nor X1-C cross-process continued Question responses.

## Scoped SystemPrompt and MCP contributions

Use `--system-prompt-file PATH` (nonempty literal UTF-8, including whitespace
and BOM) and/or `--mcp-servers-file PATH` (nonempty JSON array). Both files
are local; the MCP command/URL and execution context belong to the Host.
For example, the following is the exact shape of a local MCP JSON file with
one stdio and one HTTP server. Replace the illustrative command/URL with
authorized real values; include only servers needed for this task.

```json
[
  {"name":"local-tools","command":"/absolute/host/path/to/mcp-server","args":[],"env":[]},
  {"name":"remote-tools","type":"http","url":"https://mcp.example.invalid/mcp","headers":[]}
]
```

For stdio omit `type`; `args` is an array of strings. Both `env` and
`headers` are arrays of objects with string `name` and `value` fields
(not maps); use [] when none are needed. Keep credentials in protected local
files, not command arguments or diagnostic logs. Do not dump those files.

```sh
# Scope-only: keep stdin open and hold without sending a prompt.
dsh-pi-ctl session interact "$SID" --system-prompt-file ./instructions.txt
# Combined scope, optional callback and one authorized initial prompt.
dsh-pi-ctl session interact "$SID" --questions \
  --system-prompt-file ./instructions.txt --mcp-servers-file ./servers.json \
  'Use the requested tools for this task'
```

Use the same bidirectional process lifecycle. Contributions are acquired on
the exact Session handle before ready/initial submission and last only while
the handle remains current. Do not close just because the initial prompt was
accepted. No persistent Profile/MCP changes are made. On acquisition failure
do not fall back to an unscoped submission; preserve an unknown result
(exit 3). On `NATIVE_CONTRIBUTION_LOST` (stale, exit 4) do not automatically
reacquire. Detach releases local ownership, not proof of remote quiescence.
