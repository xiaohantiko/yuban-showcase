import { randomUUID } from 'node:crypto';
import { mixedVoice, occasionalVoice, requestedVoice, voiceAvailableFor, voiceModeFor, voiceRequest } from './voice-replies.mjs';
export { voiceRequest } from './voice-replies.mjs';
import { followupMessages } from './followup.mjs';
import { companionGreeting, companionTurnContext, validGreeting } from './companion.mjs';
import { boundedChatContext, MAX_STORED_MESSAGES } from './history.mjs';
import { dshPluginIDs, selectedPlugins } from './plugin-capabilities.mjs';
import { localTimeContext, validTimeZone } from './time-context.mjs';
import { defaultOutreachMinutes, outreachModeFor, outreachModes } from './outreach.mjs';

export const defaultSettings = Object.freeze({
  enabled: true, outreachMode: 'adaptive', afterMinutes: defaultOutreachMinutes, quietEnabled: true, quietStart: '23:00', quietEnd: '08:00',
  timeZone: 'Asia/Shanghai', voiceReplyMode: 'text', voiceReplies: false, useDeepseekVoice: false,
  companionName: '', companionPersona: '', replyStyle: 'auto', memoryEnabled: true,
  dshPlugins: Object.freeze([]),
  dshChainManaged: false,
});
export const newThread = () => ({ messages: [], lastUserAt: null, attemptedFor: null, optedIn: false, target: null });
export const newMessage = (role, text, options = {}) => ({
  id: randomUUID(), role, text, at: Date.now(), ...options,
});

export function addMessage(thread, message) {
  thread.messages.push(message);
  if (thread.messages.length > MAX_STORED_MESSAGES) thread.messages.splice(0, thread.messages.length - MAX_STORED_MESSAGES);
  return message;
}

const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const validDshPlugins = new Set(dshPluginIDs);
const replyStyles = new Set(['auto', 'quick', 'careful']);
export function readSettings(current) {
  const settings = { ...defaultSettings, ...current };
  settings.outreachMode = outreachModeFor(current);
  settings.voiceReplyMode = voiceModeFor(current);
  settings.voiceReplies = settings.voiceReplyMode === 'voice';
  if (typeof settings.greetingVoice !== 'boolean') delete settings.greetingVoice;
  settings.useDeepseekVoice = current?.useDeepseekVoice === true;
  if (!replyStyles.has(settings.replyStyle)) settings.replyStyle = defaultSettings.replyStyle;
  delete settings.companionStyle;
  settings.timeZone = validTimeZone(settings.timeZone) ? settings.timeZone : 'Asia/Shanghai';
  settings.dshPlugins = selectedPlugins(settings);
  settings.dshChainManaged = settings.dshChainManaged === true || settings.dshPlugins?.includes('chain') === true;
  return settings;
}

export function mergeSettings(current, input, now = Date.now()) {
  const next = readSettings(current);
  if ('timeZone' in input) {
    if (!validTimeZone(input.timeZone)) throw new Error('请选择有效的时区，例如 Asia/Shanghai');
    next.timeZone = input.timeZone;
  }
  if ('dshPlugins' in input) {
    const plugins = input.dshPlugins;
    if (!Array.isArray(plugins) || plugins.length > validDshPlugins.size
        || [...plugins].some((id) => !validDshPlugins.has(id)) || new Set(plugins).size !== plugins.length) {
      throw new Error('请选择有效且不重复的 DSH 插件');
    }
    // Keep old independently authorized tools working until this item is explicitly managed.
    if (plugins.includes('chain') || next.dshPlugins.includes('chain')) next.dshChainManaged = true;
    next.dshPlugins = [...plugins];
  }
  if ('companionName' in input) {
    const name = typeof input.companionName === 'string' ? input.companionName.trim() : null;
    if (name === null || name.length > 20 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) {
      throw new Error('陪伴昵称需为单行文本，最多 20 个字符');
    }
    next.companionName = name;
  }
  if ('companionPersona' in input) {
    const persona = typeof input.companionPersona === 'string' ? input.companionPersona.trim() : null;
    if (persona === null || persona.length > 1_000) throw new Error('角色设定需为文本，最多 1000 个字符');
    next.companionPersona = persona;
  }
  if ('replyStyle' in input) {
    if (!replyStyles.has(input.replyStyle)) throw new Error('请选择有效的回复方式');
    next.replyStyle = input.replyStyle;
  }
  for (const key of ['enabled', 'quietEnabled', 'useDeepseekVoice', 'memoryEnabled', 'greetingVoice']) {
    if (!(key in input)) continue;
    if (typeof input[key] !== 'boolean') throw new Error('开关值无效');
    next[key] = input[key];
  }
  if ('voiceReplyMode' in input || 'voiceReplies' in input) {
    if ('voiceReplyMode' in input && !['text', 'occasionally', 'mixed', 'voice'].includes(input.voiceReplyMode)) throw new Error('请选择有效的语音回复方式');
    if ('voiceReplies' in input && typeof input.voiceReplies !== 'boolean') throw new Error('语音开关值无效');
    next.voiceReplyMode = voiceModeFor(input);
    next.voiceReplies = next.voiceReplyMode === 'voice';
  }
  if ('outreachMode' in input) {
    if (!outreachModes.includes(input.outreachMode)) throw new Error('请选择智能联系、固定间隔或每日问候');
    if (input.outreachMode === 'daily' && next.outreachMode !== 'daily') next.dailySince = now;
    next.outreachMode = input.outreachMode;
  }
  if ('afterMinutes' in input) {
    if (!Number.isInteger(input.afterMinutes) || input.afterMinutes < 1 || input.afterMinutes > 10080) {
      throw new Error('等待时间须在 1 分钟到 7 天之间');
    }
    next.afterMinutes = input.afterMinutes;
    // Clients predating adaptive outreach only send a fixed wait time.
    if (!('outreachMode' in input)) next.outreachMode = 'manual';
  }
  for (const key of ['quietStart', 'quietEnd']) {
    if (!(key in input)) continue;
    if (typeof input[key] !== 'string' || !validTime.test(input[key])) throw new Error('时间格式无效');
    next[key] = input[key];
  }
  if (next.quietEnabled && next.quietStart === next.quietEnd) throw new Error('免打扰开始和结束时间需要不同');
  return next;
}

const minuteOfDay = (time) => time.slice(0, 2) * 60 + Number(time.slice(3));
const timeFormats = new Map();
function clockMinute(at, timeZone) {
  if (!timeFormats.has(timeZone)) {
    if (timeFormats.size >= 16) timeFormats.delete(timeFormats.keys().next().value);
    timeFormats.set(timeZone, new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  return minuteOfDay(timeFormats.get(timeZone).format(at));
}
export function isQuiet(at, settings) {
  if (!settings.quietEnabled) return false;
  const time = clockMinute(at, settings.timeZone);
  const start = minuteOfDay(settings.quietStart);
  const end = minuteOfDay(settings.quietEnd);
  return start < end ? time >= start && time < end : time >= start || time < end;
}

export function nextGreeting(thread, settings, now = Date.now()) {
  if (!settings.enabled || !thread.lastUserAt || thread.attemptedFor === thread.lastUserAt) return null;
  const lastUser = thread.messages?.findLast(({ role }) => role === 'user');
  if (lastUser?.kind !== 'search' && /(?:^|[，。！；,;]\s*)(?:你|请)?(?:先|暂时|现在)?(?:(?:别|不要|不用)(?:再)?(?:打扰我|来找我|联系我)|等我(?:主动)?(?:来)?找你)(?:[啦了呀吧]|就好)?(?=$|[。！；，,;.!])/u.test(lastUser?.text ?? '')) return null;
  const at = Math.max(now, thread.lastUserAt + settings.afterMinutes * 60_000);
  if (!isQuiet(at, settings)) return at;
  const delay = (minuteOfDay(settings.quietEnd) - clockMinute(at, settings.timeZone) + 1440) % 1440;
  const expected = Math.floor(at / 60_000) * 60_000 + delay * 60_000;
  if (clockMinute(expected, settings.timeZone) === minuteOfDay(settings.quietEnd)) return expected;
  // DST can skip or repeat local clock minutes. Keep ordinary scheduling O(1),
  // and use a bounded search only when that shortcut crosses an offset change.
  for (let candidate = Math.floor(at / 60_000) * 60_000 + 60_000; candidate <= at + 27 * 60 * 60_000; candidate += 60_000) {
    if (!isQuiet(candidate, settings)) return candidate;
  }
  return expected;
}

export const searchRequest = /^(?:[\s/]*(?:查资料|查一下|帮我查(?:一下)?|搜索|搜一下|帮我搜|search)\s*[:：]?)/i;
export const commandOn = /^(?:\/|#)?\s*(?:开启|打开|启用)(?:问候|主动找我)$/;
export const commandOff = /^(?:\/|#)?\s*(?:关闭|停用|取消|停止)(?:问候|主动找我)$/;

export async function createReply(providers, settings, messages, text, { mode, voice, transport, at = Date.now(), memoryContext, ownerName, timeContext, weatherContext, story = false } = {}) {
  const { companionName, companionPersona, memoryEnabled = true } = settings;
  const requested = requestedVoice(text, companionName);
  const voiceAvailable = voiceAvailableFor(providers, settings);
  const input = text.replace(voiceRequest, '').trim() || '可以陪我聊聊吗？';
  const kind = !weatherContext?.requested && (mode === 'search' || searchRequest.test(input)) ? 'search' : 'chat';
  const query = kind === 'search' ? (input.replace(searchRequest, '').trim() || input) : input;
  let result;
  let generated = true;
  try {
    result = await providers.reply({
      messages: boundedChatContext(kind === 'search' ? [] : messages, query, { story, at: timeContext ? at : undefined }),
      mode: kind, companionName, companionPersona,
      ...(transport === 'qq' && kind === 'chat' ? { voiceDelivery: voiceAvailable ? (requested ? 'requested' : 'available') : 'unavailable' } : {}),
      ...(kind === 'chat' ? { turnContext: companionTurnContext(messages, query), replyStyle: settings.replyStyle ?? 'auto' } : {}),
      ...(story && kind === 'chat' ? { story: true } : {}),
      ...(timeContext ? { timeContext } : {}),
      ...(weatherContext ? { weatherContext } : {}),
      ...(typeof ownerName === 'string' ? { ownerName } : {}),
      memoryContext: memoryEnabled ? memoryContext : undefined,
    });
  } catch {
    generated = false;
    result = { text: kind === 'search' ? '这次没能连上资料来源，稍后再试试好吗？' : '刚才没能生成回复。你想接着聊时，可以再发一句。' };
  }
  if (transport === 'qq' && kind === 'chat' && (!generated || result?.modelFailure)) {
    return newMessage('assistant', '刚才没能接上这句话，等会儿再聊好吗？', {
      at, modelFailure: result?.modelFailure ?? '生成回复时发生错误',
    });
  }
  const sources = Array.isArray(result?.sources) ? result.sources.filter((item) => typeof item?.title === 'string' && /^https?:\/\//i.test(item?.url)).slice(0, 5) : [];
  const reply = typeof result?.text === 'string' && result.text.trim() ? result.text : '怎么啦，想跟我说说吗？';
  const preference = voiceModeFor(settings);
  const context = { messages, input, reply, at, searching: kind === 'search', weather: Boolean(weatherContext?.requested), story, companionName };
  const wantsVoice = requested ?? (voice === true || preference === 'voice' || (generated && result?.text && voiceAvailable
    && ((preference === 'mixed' && mixedVoice(context)) || (preference === 'occasionally'
      && occasionalVoice({ ...context, quiet: isQuiet(at, { ...defaultSettings, ...settings }) })))));
  return newMessage('assistant', reply, {
    ...(kind === 'chat' && !wantsVoice && !sources.length && ((result?.text?.length ?? 0) >= 52 || /\n\s*\n/u.test(result?.text ?? '')) ? { kind: 'chat' } : {}),
    at, ...(sources.length ? { sources } : {}), ...(wantsVoice && !sources.length ? { voice: true } : {}),
  });
}

export async function createGreeting(providers, settings, messages, options = {}) {
  const { at = Date.now(), ownerName, idleMinutes, memoryContext, weatherContext, followupPlan } = typeof options === 'number' ? { at: options } : options;
  const { companionName, companionPersona, memoryEnabled = true } = settings;
  const context = {
    ...(followupPlan ? { followupPlan } : {}),
    ...(weatherContext ? { weatherContext } : {}),
    messages: followupPlan ? followupMessages(messages, followupPlan, settings.timeZone, at) : messages.slice(-8), companionName, companionPersona, idleMinutes,
    ...(typeof ownerName === 'string' ? { ownerName } : {}),
    memoryContext: memoryEnabled && memoryContext ? { traits: memoryContext.traits, personality: memoryContext.personality } : undefined,
    timeContext: localTimeContext(at, settings.timeZone),
  };
  let result;
  try { result = await providers.greeting(context); } catch { /* Use a local greeting. */ }
  return newMessage('assistant', validGreeting(result?.text, context) || companionGreeting(context), { kind: 'greeting', at });
}

export function renderForTransport(message) {
  return [message.text, ...(message.sources ?? []).map((s) => `${s.title}：${s.url}`)].join('\n');
}

export function transportError(err) {
  const code = err?.code;
  if (typeof code === 'number') return `平台返回 ${code}`;
  if (Number.isInteger(err?.status)) return `请求返回 ${err.status}`;
  return '发送失败，请检查平台权限和连接设置';
}
