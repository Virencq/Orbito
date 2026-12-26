import type { ScheduledTask } from '../types/task'
import { useOperations } from './operations'

export function digest(tasks: ScheduledTask[], now: Date, time: string, previous?: string) {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-')
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || day === previous) return
  const [hour, minute] = time.split(':').map(Number)
  if (now.getHours() * 60 + now.getMinutes() < hour * 60 + minute) return
  const until = new Date(now)
  until.setHours(24, 0, 0, 0)
  const pending = tasks.filter(
    (t) => t.lastStatus === 'waiting_for_approval' || t.lastStatus === 'failed' || t.deliveryError,
  )
  const upcoming = tasks.filter((t) => t.enabled && t.nextRunAt !== null && t.nextRunAt < until.getTime())
  const finished = tasks.filter(
    (t) => t.lastStatus === 'completed' && t.lastFinishedAt && t.lastFinishedAt >= now.getTime() - 86_400_000,
  )
  return {
    day,
    summary:
      pending.length +
      ' need attention · ' +
      upcoming.length +
      ' due by midnight · ' +
      finished.length +
      ' completed in the last 24 hours',
    priorities: pending.slice(0, 5).map((t) => t.name),
  }
}
export function refreshBriefing(tasks: ScheduledTask[]) {
  const { briefingAt, briefing, alerts } = useOperations.getState()
  if (!briefingAt) return
  const next = digest(tasks, new Date(), briefingAt, briefing?.day)
  if (!next) return
  useOperations.setState({ briefing: next })
  if (alerts && typeof Notification !== 'undefined' && Notification.permission === 'granted')
    new Notification('Orbito daily briefing', { body: next.summary })
}
