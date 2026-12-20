import type { Register } from 'claude-code'

import { endFlow, register as agents, startAgents } from './agents'
import { register as controlcentre } from './controlcentre'
import { promptContext, register as brainstorm, startBrainstorm } from './brainstorm'
import { register as notes } from './notes'
import { register as process, startProcess } from './process'

// The one hooks module of the plugin, named by hooks.json under modules.
export const register: Register = (on, options) => {
  controlcentre(on, options)
  brainstorm(on, options)
  notes(on, options)
  process(on, options)
  agents(on, options)

  // The engine takes one session.start hook per module, so each file exports a start function.
  // A failed open of the Process pane toasts its reason, and the session start goes on.
  on('session.start', async ($, e, next) => {
    await startBrainstorm($)
    await startProcess($).catch(err =>
      $.ui.toast(`Process: ${err instanceof Error ? err.message : String(err)}`),
    )
    await startAgents($)
    return next(e)
  })

  // The engine takes one prompt.submit hook per module: a submitted prompt ends a finished flow
  // and adds the line of a live brainstorm.
  on('prompt.submit', async ($, e, next) => {
    await endFlow($).catch(err =>
      $.ui.toast(`Agents band failed: ${err instanceof Error ? err.message : String(err)}`),
    )
    const line = await promptContext($)
    if (line === null) return next(e)
    return next({ ...e, context: [...(e.context ?? []), line] })
  }).catch(($, e, next) => {
    $.ui.toast(`brainstorm band failed: ${next.error.message ?? next.error.kind}`)
    return next(e)
  })
}
