import type { AgentTask, TaskFeedback } from '../../../shared/types.ts'
import { tasksGate, evictTasks, hydrateTaskLogs } from './taskLog.ts'

/** A test's fixture: these canvases' whole logs, as if read. Nothing is read at boot: a canvas's
 *  tasks and feedback are read when it opens (`logsKeeper`). */
export function hydrateLogs(data: { tasks?: Map<string, AgentTask[]>; feedback?: Map<string, TaskFeedback[]> }) {
  hydrateTaskLogs(data, Date.now())
}

/** Wired by server/bootstrap.ts: a canvas's tasks and feedback are read with its content and let go with it
 *  (store.keepPerCanvas). */
export const logsKeeper = { load: tasksGate, evict: evictTasks }
