---
type: general
owners: [H, HC, C]
---
# workflow type: general

This workflow serves a project without a research loop. The PM runs the loop of `agents/pm.md` of the
plugin and nothing else. A deploy of this definition materializes
`.workflow-general/workflow.md` onto a project.

## legend
- **[H]** the author owns the step.
- **[HC]** the author and the PM reason jointly.
- **[C]** the PM or a session runs the step.

## flow
1. **Scope** the next cycle with the author: one milestone, its issues. **[HC]**
2. **Resolve** each issue through a `workspace:worker` background session. On a plan
   issue it writes the plan and opens the block issues. **[C]**
3. **Accept** each PR by section The stages of `agents/pm.md` of the plugin. **[C]**
4. **Close** the milestone when its issues are closed, and open the next cycle. **[HC]**

## cadence
The workflow keeps no ledger. The open issues are the checklist, the milestone is the cycle, and the closed
PRs are the record.

## reroute
- A worker dispatches its runners and its reviewers by section The tasks of `agents/worker.md`
  of the plugin.
