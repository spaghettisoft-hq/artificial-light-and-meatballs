# Decisions

What is settled, and why. Newest first. To change one, add a row that says which one it replaces.

| Date | Decision | Why |
| --- | --- | --- |
| 2026-12-23 | **MIT license.** FFmpeg and the voice models are never in the repository or an installer. They are downloaded when first needed and checked against a pinned SHA-256. | The code stays free to use. FFmpeg's license depends on the build, and the models are large and have terms of their own. |
| 2026-12-23 | **One desktop app.** Tauri 2 hosts the Axum API on a loopback port with a token for each launch, over an embedded SQLite database. Postgres goes away in M1. | Nobody who wants to make a film should have to install a database or run a server. |
| 2026-12-23 | **UI SDK (`@ui-sdk/core`) and `json-render` for the controls and for views that agents compose,** from M3. This reverses the earlier choice to leave UI SDK out because it took 90 KB of a 250 KB first load. | The app now loads from its own disk, so that size no longer costs anybody time. Agents get to see and use the same controls as the director, and can only show components we tested. |
| 2026-12-23 | **A workspace is `studio` or `private`.** Today that is only a label. From M3 on, work in a `private` workspace never leaves the machine: only local models may read it. | A label that looks like protection has to become protection. Until it does, the app must not promise it. |
| 2026-12-23 | **One required check, `ci-merge-gate`.** A classifier maps the changed paths to the jobs they need, and anything it doesn't know runs everything. | Small changes stay quick, and a new folder can't slip past the checks. |
| 2026-12-23 | **A testing trophy.** Whole user flows first, randomized simulation with `tear` for the few state machines where a bug costs money or words, and small tests for pure logic. No unit tests of glue code with everything mocked. | Thousands of mocked tests slow every change down and still miss what breaks. |
| 2026-12-23 | **The Projectionist** is the mascot, and take C in `brand/mark` is the icon. | One character carries the name, the icon and onboarding. |
