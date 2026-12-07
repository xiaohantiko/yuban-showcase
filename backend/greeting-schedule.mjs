import { planFollowup } from './followup.mjs';
import { isQuiet, nextGreeting } from './logic.mjs';
import { localTimeContext } from './time-context.mjs';

const day = 86_400_000;
const declinesContact = /(?:别|不要|不用|不必|不许)(?:再|主动|再主动)?(?:来?找我|来?联系我|打扰我|来?问候我|(?:给我|给我再)?发(?:送)?(?:消息|信息|问候))|等我(?:主动)?(?:来)?(?:找你|联系你)|(?:don't|do not|stop) (?:text(?:ing)?|messag(?:e|ing)|contact(?:ing)?) me/iu;

export function confirmedHistory(thread) {
  return (thread.messages ?? []).filter(item => !item.pendingDelivery);
}

function hasConversation(thread) {
  if (thread.confirmedChatFor != null) return thread.confirmedChatFor > 0;
  // Earlier versions only recorded ordinary conversation and searches in history.
  // Exclude search results and unsolicited messages when reading these old threads.
  const history = thread.messages ?? [];
  return history.some((item, i) => item.role === 'assistant' && !item.pendingDelivery && !['greeting', 'search'].includes(item.kind)
    && history[i - 1]?.role === 'user' && history[i - 1].kind !== 'search');
}

export function dueGreeting(thread, settings, now) {
  if (!thread?.optedIn || thread.storyTurn || !thread.lastUserAt || !settings.enabled
      || isQuiet(now, settings) || !hasConversation(thread)) return null;
  if (settings.outreachMode === 'manual') {
    if (now - thread.lastUserAt >= 30 * 86_400_000 || nextGreeting(thread, settings, now) !== now) return null;
    return { anchor: thread.lastUserAt, stage: 1, reason: 'manual', expiresAt: thread.lastUserAt + 30 * 86_400_000 };
  }
  if (settings.outreachMode === 'daily') {
    const anchor = thread.lastUserAt;
    if (!Number.isSafeInteger(anchor) || now - anchor < day) return null;
    const messages = thread.messages ?? [];
    const lastUser = messages.findLast(item => item.role === 'user' && item.kind !== 'search');
    if (declinesContact.test(lastUser?.text ?? '')) return null;
    // A legacy manual attempt may have succeeded without recording a time.
    // Switching to daily starts a full cooldown for that ambiguous attempt.
    const previous = thread.followup;
    const unknownAttempt = thread.attemptedFor === anchor && (previous?.anchor !== anchor || !Number.isSafeInteger(previous.at));
    if (unknownAttempt && !Number.isSafeInteger(settings.dailySince)) return null;
    const sent = messages.findLast(item => item.role === 'assistant' && item.kind === 'greeting' && Number.isSafeInteger(item.at));
    const lastAttempt = Math.max(unknownAttempt ? settings.dailySince : 0, previous?.at ?? 0, sent?.at ?? 0);
    if (!Number.isSafeInteger(lastAttempt) || now - lastAttempt < day) return null;
    if (lastAttempt && localTimeContext(lastAttempt, settings.timeZone).localDate === localTimeContext(now, settings.timeZone).localDate) return null;
    return { anchor, stage: 1, reason: 'daily', expiresAt: now + day };
  }
  if (thread.confirmedChatFor != null && thread.confirmedChatFor !== thread.lastUserAt) return null;
  // Ordinary replies are stored before transport I/O for deduplication; only confirmed exchanges count.
  const plan = planFollowup({ ...thread, messages: confirmedHistory(thread) }, settings, now);
  return plan && plan.dueAt <= now && now < plan.expiresAt ? plan : null;
}
