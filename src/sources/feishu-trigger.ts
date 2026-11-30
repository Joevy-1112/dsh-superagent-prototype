/** Normalizes Feishu live events, chat history items, and topic replies into domain Triggers. */
import { z } from 'zod'
import { key, type ChannelRef, type Trigger } from '../core/index.ts'
import type { FeishuMessage, FeishuRef } from './feishu-read.ts'

export const SOURCE = 'feishu'
/** A bot's mentionable open_id, or undefined for anything else (an app ID, a person's ID, or a malformed value). */
export const openIdFrom = (value: unknown): string | undefined => typeof value === 'string' && /^ou_[A-Za-z0-9]+$/.test(value) ? value : undefined
/**
 * Constructs a Feishu reply channel address; records `direct` explicitly because both group and direct chat IDs start
 * with `oc_`. A bot sender records `bot`, and its mentionable `openBotId` when known, so replies can @ it.
 */
export const feishuChannel = (chatId: string, messageId: string, direct = false, bot = false, openBotId?: string): ChannelRef => {
  const mention = openIdFrom(openBotId)
  return { source: SOURCE, thread: `feishu:${chatId}`, address: { chatId, messageId, ...direct ? { direct: 'true' } : {},
    ...bot ? { bot: 'true' } : {}, ...mention ? { openBotId: mention } : {} } }
}
/** A message as the live event consumer prints it; the history and topic-page paths normalize what they read into this shape. */
const EventSchema = z.object({ message_id: z.string(), chat_id: z.string(), chat_type: z.enum(['p2p', 'group']),
  sender_id: z.string(), sender_type: z.enum(['user', 'bot']), open_bot_id: z.string().optional(), content: z.string(), create_time: z.string(),
  mentions: z.array(z.object({ id: z.string(), key: z.string().optional(), name: z.string().optional() })).default([]),
  root_id: z.string().optional(), parent_id: z.string().optional(), thread_id: z.string().optional(), message_app_link: z.url().optional() })
/** The sender fields of a bot message, which a consumer resolves to an open_id before normalization; undefined for a person. */
export function botSender(input: unknown): { messageId: string; appId: string; openId?: string } | undefined {
  const parsed = z.object({ message_id: z.string(), sender_id: z.string(), sender_type: z.enum(['user', 'bot']), open_bot_id: z.string().optional() })
    .safeParse(input)
  if (!parsed.success || parsed.data.sender_type !== 'bot') return undefined
  return { messageId: parsed.data.message_id, appId: parsed.data.sender_id, ...parsed.data.open_bot_id ? { openId: parsed.data.open_bot_id } : {} }
}
export type FeishuEvent = z.infer<typeof EventSchema>
export const feishuThreadId = (chatId: string, rootId: string | undefined, messageId: string): string => `${chatId}:${rootId ?? messageId}`
/** Deterministic trigger ID for a Feishu message; every read path for this message produces the same ID. */
export const feishuTriggerId = (messageId: string): string => key('feishu', messageId)
export const withMentionNames = (text: string, mentions: { key?: string | undefined; name?: string | undefined }[]): string =>
  mentions.reduce((result, mention) => mention.key && mention.name ? result.replaceAll(mention.key, `@${mention.name}`) : result, text)
/**
 * Parses a Feishu message timestamp into an ISO-8601 string: live events and the history API return epoch milliseconds as a
 * string, whereas topic/thread pages return a local timestamp string such as `2026-09-11 12:00`.
 */
export function feishuTime(value: string): string {
  const time = /^\d+$/.test(value) ? Number(value) : Date.parse(value)
  if (!Number.isFinite(time)) throw new Error(`Unreadable Feishu message time: ${value}`)
  return new Date(time).toISOString()
}
/**
 * Converts a normalized Feishu event into a Trigger, returning undefined for messages sent by the bot itself.
 * `resolvedBotOpenId` is the sender's open_id when the event carries only the app ID; a bot sender's known open_id
 * is recorded on the Trigger and its Channel so replies can mention it.
 */
export function feishuTrigger(input: unknown, botId: string, botAppId: string, resolvedBotOpenId?: string): Trigger | undefined {
  const event = EventSchema.parse(input)
  if (event.sender_id === botId || event.sender_id === botAppId) return
  const direct = event.chat_type === 'p2p'
  const mentioned = event.mentions.some(mention => mention.id === botId || mention.id === botAppId)
  const thread = feishuThreadId(event.chat_id, event.root_id, event.message_id)
  const human = event.sender_type === 'user'
  const openBotId = human ? undefined : openIdFrom(event.open_bot_id) ?? openIdFrom(event.sender_id) ?? openIdFrom(resolvedBotOpenId)
  return { id: feishuTriggerId(event.message_id), source: SOURCE, threads: [{ source: SOURCE, id: thread }],
    actor: { source: SOURCE, id: event.sender_id }, human,
    ...(direct ? { addressed: 'direct' as const } : mentioned ? { addressed: 'mention' as const } : {}),
    at: feishuTime(event.create_time), text: withMentionNames(event.content, event.mentions),
    channel: feishuChannel(event.chat_id, event.message_id, direct, !human, openBotId), ...(event.message_app_link ? { url: event.message_app_link } : {}),
    meta: { chatId: event.chat_id, messageId: event.message_id, direct, mentioned, ...(event.root_id ? { rootId: event.root_id } : {}),
      ...(event.parent_id ? { parentId: event.parent_id } : {}), ...(event.thread_id ? { threadId: event.thread_id } : {}),
      ...(openBotId ? { openBotId } : {}) } }
}
/**
 * Rebuilds a Trigger's reply Channel with its bot sender's mention, which an address stored before the open_id was known
 * lacks; a person's Trigger, or one no longer from this Source, keeps its stored Channel.
 */
export function feishuReplyChannel(trigger: Trigger): ChannelRef | undefined {
  const channel = trigger.channel
  if (!channel || trigger.source !== SOURCE || trigger.human) return channel
  const meta = trigger.meta as { openBotId?: unknown }
  const openBotId = openIdFrom(meta.openBotId) ?? openIdFrom(trigger.actor.id)
  return { ...channel, address: { ...channel.address, bot: 'true', ...openBotId ? { openBotId } : {} } }
}
export const feishuParent = (trigger: Trigger): string | undefined =>
  trigger.source === SOURCE && typeof trigger.meta.parentId === 'string' ? feishuTriggerId(trigger.meta.parentId) : undefined
export function feishuRef(trigger: Trigger): FeishuRef | undefined {
  const meta = trigger.meta as { chatId?: string; messageId?: string }
  if (trigger.source !== SOURCE || !meta.chatId || !meta.messageId) return undefined
  return { triggerId: trigger.id, chatId: meta.chatId, messageId: meta.messageId, at: trigger.at }
}

/** A message from the history API; a deleted message may have no body/content. */
export const HistoricalMessageSchema = z.looseObject({
  message_id: z.string(), chat_id: z.string(), create_time: z.string(),
  root_id: z.string().optional(), parent_id: z.string().optional(), thread_id: z.string().optional(),
  deleted: z.boolean().optional(), message_app_link: z.string().optional(),
  sender: z.looseObject({ id: z.string().default(''), sender_type: z.string(), open_bot_id: z.string().optional() }),
  body: z.looseObject({ content: z.string() }).optional(),
  mentions: z.array(z.looseObject({ id: z.string(), key: z.string().optional(), name: z.string().optional() })).optional(),
})
export type HistoricalMessage = z.infer<typeof HistoricalMessageSchema>
/** One page of the history API; items are validated individually so an unreadable item is skipped alone. */
export const HistoryPageSchema = z.looseObject({
  items: z.array(z.unknown()).default([]), has_more: z.boolean().default(false), page_token: z.string().optional(),
})
export function historyText(message: HistoricalMessage): string {
  let content: unknown
  try { content = JSON.parse(message.body?.content ?? '') }
  catch { content = message.body?.content ?? '' /* Feishu also returns plain-text system messages. */ }
  const plain = content && typeof content === 'object' && 'text' in content && typeof content.text === 'string' ? content.text : undefined
  return typeof content === 'string' ? content : plain ?? JSON.stringify(content)
}
export function historyEvent(message: HistoricalMessage, chatId: string, direct: boolean): unknown {
  return { message_id: message.message_id, chat_id: chatId, chat_type: direct ? 'p2p' : 'group', create_time: message.create_time,
    sender_id: message.sender.id, sender_type: message.sender.sender_type === 'user' ? 'user' : 'bot', open_bot_id: message.sender.open_bot_id,
    content: historyText(message), mentions: message.mentions ?? [], root_id: message.root_id, parent_id: message.parent_id, thread_id: message.thread_id,
    message_app_link: message.message_app_link }
}
/**
 * Adapts a topic-page message into the live-event schema, falling back to `root` when Feishu omits `root_id` on replies;
 * an app's message carries its bot's `open_bot_id`, and a deleted message may have no content.
 */
export function topicEvent(message: FeishuMessage, chatId: string, direct: boolean, root: string): unknown {
  return { message_id: message.message_id, chat_id: chatId, chat_type: direct ? 'p2p' : 'group', create_time: message.create_time,
    sender_id: message.sender.open_bot_id ?? message.sender.id, sender_type: message.sender.sender_type === 'user' ? 'user' : 'bot',
    open_bot_id: message.sender.open_bot_id, content: message.content ?? '', mentions: message.mentions ?? [], parent_id: message.parent_id, thread_id: message.thread_id,
    root_id: message.root_id ?? (message.message_id === root ? undefined : root), message_app_link: message.message_app_link }
}
