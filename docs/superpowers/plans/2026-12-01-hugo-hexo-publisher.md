# Hugo and Hexo Publisher Implementation Plan

> Work through each checkpoint in the existing feature worktree. Use isolated fixtures for all builds and mutations.

**Goal:** Import existing Hugo and Hexo sites, render their installed themes locally, edit articles, and apply or undo basic appearance settings.

**Architecture:** Share framework detection across workspace services. Native build adapters generate independent preview or verification artifacts. Keep Quartz workflows unchanged while each new framework earns its capabilities through acceptance tests.

**Tech Stack:** Electron, TypeScript, Vitest, Hugo CLI, project-local Hexo CLI.

### 1. Framework discovery and native builds

- [x] Add fixtures proving Hugo TOML/YAML/JSON and Hexo recognition. Use a shared read-only detector and keep Quartz precedence tests.
- [x] Add a native build entry point for disposable snapshots with separate output. Hugo uses an explicit destination and draft flag. Hexo uses a project-local CLI and config overlay. Require index.html before reporting build success.
- [x] Cover engine selection, destination conflicts, draft flags and cancellation. In real PaperMod and Landscape fixtures, verify previews include a test draft while public builds exclude it.

### 2. Local preview and article editing

- [x] Classify standard article paths and preserve YAML, TOML and JSON front matter when replacing only the Markdown body.

- [ ] Wire runtime diagnostics through `blogImport.ts`, `blogAvailability.ts`, `workspace.ts` and `previewRuntime.ts`. Serve the native build output over the existing loopback policy. Verify first build, rebuild, failure, and cleanup.
- [ ] Generalize article IDs in `shared/contracts.ts`, `shared/ipcSchemas.ts`, `noteIndex.ts` and `noteFiles.ts`. Preserve unknown front matter, per-format metadata, owner file, and image references. Test Hugo and Hexo separately before enabling writes.
- [ ] Integrate native build verification in `publish.ts` and adapt changes classification. Assert a public build omits drafts and the staged Git index excludes Publisher-private files. Keep publishing disabled where these checks cannot be enforced.

### 3. Real themes and desktop acceptance

- [x] Implement native theme CSS generation and prepare managed appearance writes. Test application and undo via the existing transaction in a prepared scratch workspace. Verify title, body, line height and color in Chromium against real PaperMod and Landscape build output.

- [ ] Add Hugo PaperMod and Hexo Landscape appearance adapters and exact managed-path checks in the existing appearance transaction engine. Apply generated CSS using PaperMod's extension directory and Hexo's injector.
- [ ] Support draft CSS preview, validation against built HTML, conflict handling and undo. Verify the built page's computed colors, font sizes and content width rather than checking CSS strings alone.
- [ ] Run end-to-end scenarios for both real generators and a Quartz regression. Package and update the installed Publisher after the feature is usable end to end.
