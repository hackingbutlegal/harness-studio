# Guided build

Part of the [Harness Studio](../README.md) documentation.

## The combined plan

The build preview and write cover every chosen component at once, through
`POST /api/build/plan` and `POST /api/build/apply` (see [the API reference](api.md)).

How the plan is made:

1. The chosen components are put in dependency order (a component comes after the ones in its
   `dependsOn`; ties keep the registry order).
2. Each component plans against the files as the earlier components in the same build would
   leave them. Two components that edit one file, for example `CLAUDE.md`, therefore add their
   marker blocks to one planned change. The `before` of that change is the file on disk.
3. The changes are merged into one content-addressed plan, with a list of the paths each
   component changes.

A component with no saved settings stops the plan before anything is planned, and the error
names it. Local Validation needs no saved settings.

If any file changed on disk between preview and write, the whole build is refused and nothing
is written. Preview again to see the new diff.
