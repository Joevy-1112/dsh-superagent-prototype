/** Ticket stage classification and retry eligibility (docs/003). */
import { latestAssignment, waitsForPerson, type Ticket } from './model.ts'

/**
 * High-level execution stage of a ticket: waiting on a person, waiting for its own child tickets to settle, actively working
 * or queued, idle between turns, or ended.
 */
export type TicketStage = { stage: 'person'; action: 'delivery' | 'answer' | 'review' | 'blocked' | 'failed' }
  | { stage: 'children' } | { stage: 'working'; action?: 'queued' } | { stage: 'idle' } | { stage: 'ended' }

/**
 * Classifies a ticket's stage; the rules follow the table in docs/003 in order, where the first matching row wins.
 * `awaitingChildren` is how many of the ticket's child tickets are still open: a ready report can end the ticket only once
 * they settle, so until then the ticket waits in the `children` stage instead of asking a person to review a partial result.
 */
export function ticketStage(ticket: Ticket, awaitingChildren = 0): TicketStage {
  if (ticket.ended) return { stage: 'ended' }
  if (ticket.delivery) return { stage: 'person', action: 'delivery' }
  if (ticket.attention) return { stage: 'person', action: 'answer' }
  const assignment = latestAssignment(ticket)
  const report = assignment?.report?.state
  if (report === 'ready') return awaitingChildren > 0 ? { stage: 'children' } : { stage: 'person', action: 'review' }
  // A human follow-up after a blocked or failed report returns the ticket to the executor.
  if ((report === 'blocked' || report === 'failed') && waitsForPerson(ticket)) return { stage: 'person', action: report }
  if (!assignment || assignment.state === 'pending') return { stage: 'working', action: 'queued' }
  if (report === 'waiting' || assignment.state === 'ended') return { stage: 'idle' }
  return { stage: 'working' }
}

/** True when an open ticket is stalled on a blocked/failed report without a newer human follow-up, or has a failed input delivery. */
export function canRetry(ticket: Ticket): boolean {
  return !ticket.ended && (waitsForPerson(ticket) || !!ticket.delivery)
}
