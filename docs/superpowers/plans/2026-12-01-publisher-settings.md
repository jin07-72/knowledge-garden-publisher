# Publisher settings implementation plan

**Goal** Add a global settings entry for language, update preferences, and new-note visibility.

**Architecture** Store validated preferences per user. Route Electron update operations through the existing trusted IPC and shutdown barrier. Localize the settings and principal editor panels through React context.

- [ ] Add a tested preferences store and typed, allowlisted IPC bridge.
- [ ] Add the release provider, update policy and tests. Stage installation behind the renderer save and normal shutdown barrier.
- [ ] Add the status-bar entry and test the settings form, update controls, and language selection.
- [ ] Verify the windows package, existing blog workflows, and the absence of a published update asset.
