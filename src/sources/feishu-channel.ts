/** Feishu outbound channel: posts threaded bot replies and constructs chat deep links. */
import type { OutboundMessage } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { checkedImText } from '../infra/text.ts'
import type { SourceContext } from './host.ts'
import type { ChannelLink, ChannelLinks } from './kind.ts'
import { feishuTriggerId } from './feishu-trigger.ts'

/** Feishu or Lark AppLink that opens a chat; used when the message's own link was not delivered with the event. */
export const feishuChatLink = (brand: 'feishu' | 'lark', chatId: string): string =>
  `https://applink.${brand === 'lark' ? 'larksuite.com' : 'feishu.cn'}/client/chat/open?openChatId=${encodeURIComponent(chatId)}`
/**
 * True when Feishu permanently rejects a reply because the target message was recalled, withdrawn, or not found.
 * Only a Feishu response carrying one of these error codes means the target message is gone; timeouts or crashes do not.
 */
const gone = (error: unknown): boolean => error instanceof CliError && error.code !== undefined && (error.code === 230011
  || /withdrawn/i.test(error.message) || (Math.floor(error.code / 100) === 2300 && /not found/i.test(error.message)))
/**
 * Replies in the topic of the target message; Feishu keeps at most one reply per idempotency key (the outgoing message's `message.id`).
 * Feishu delivers a bot's messages only when they mention it, so a reply to a bot sender is prefixed with its mention; one whose
 * open_id is unknown goes without and logs why, and a person's message is never mentioned. A worker's reply or notice goes out
 * as the worker bot (`message.bot`), and the router/orchestrator's as its own bot.
 */
export async function sendFeishu(host: Pick<SourceContext, 'commands' | 'log'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const messageId = message.channel.address.messageId
  if (!messageId) throw new Error('Missing Feishu reply target')
  const { bot, openBotId } = message.channel.address
  if (bot === 'true' && !openBotId && (message.kind === 'reply' || message.kind === 'notice')) {
    host.log?.(`A Feishu bot message has no open_id; sending its ${message.kind} without a mention`)
  }
  const mention = bot === 'true' && openBotId && /^ou_[A-Za-z0-9]+$/.test(openBotId) ? `<at user_id="${openBotId}"></at> ` : ''
  const text = checkedImText(`${mention}${message.text}`)
  const reply = ['im', '+messages-reply', '--message-id', messageId, '--markdown', text, '--reply-in-thread', '--idempotency-key', message.id]
  try { await host.commands.lark(reply, undefined, message.bot ?? 'orchestrator') }
  catch (error) {
    if (gone(error)) return 'gone'
    throw error
  }
  return 'sent'
}
/** Fallback chat link on the bot's brand; the message's own deep link on its Trigger is preferred when available. */
export const feishuLink = (address: Record<string, string>, links: ChannelLinks): ChannelLink => ({
  url: feishuChatLink(links.feishu?.brand ?? 'feishu', address.chatId ?? ''), label: { zh: '飞书消息', en: 'Feishu message' },
  ...address.messageId ? { triggerId: feishuTriggerId(address.messageId) } : {},
})
