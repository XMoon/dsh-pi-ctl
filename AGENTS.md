# dsh-pi-ctl

Use mise with the pinned Node and pnpm versions. Run `mise run setup` and
`mise run check` before handing off changes. Integration tests must use an
isolated profile/home; never send test prompts to a user's sessions.
Use the target profile's public Native Client entry; do not install or bundle
a second DSH runtime, read private Host state, retry an unknown write, or
automatically start/stop a Host. Close only resources owned by this invocation.
Keep tests focused on CLI behavior; the SDK owns its own business semantics.
Keep plans and one-time evidence outside the repository. Update the README and
agent skill when user-facing commands change. No push, merge, tag or publish
without explicit Owner authorization.
