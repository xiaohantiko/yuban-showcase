import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReply, defaultSettings, mergeSettings, readSettings } from './logic.mjs';
import { greetingVoiceAvailable, requestedVoice, requestedVoiceMode, selectedVoice, voiceModePatch } from './voice-replies.mjs';
import { visibleSettings } from './weather.mjs';

const at = Date.parse('2026-11-20T16:00:00+08:00');
const minute = 60_000;
const settings = mergeSettings(defaultSettings, { voiceReplyMode: 'occasionally', companionName: '小晴' });
function history(count = 4, end = at, gap = 2 * minute) {
  return Array.from({ length: count }, (_, i) => {
    const when = end - (count - i) * gap;
    return [{ role: 'user', text: '这段旋律你觉得如何？', at: when },
      { role: 'assistant', text: '鼓声很轻，听着挺舒服。', at: when }];
  }).flat();
}
async function turn(input, options = {}) {
  const providers = { voiceAvailable: true, reply: async () => ({ text: '好呀，那我轻声跟你说一句。' }), ...options.providers };
  return createReply(providers, options.settings ?? settings, options.messages ?? history(), input, { at, ...options.context });
}

test('voice settings migrate the existing switch and require explicit account consent for speaking with the chat key', () => {
  assert.equal(readSettings({}).voiceReplyMode, 'text');
  assert.equal(readSettings({ voiceReplies: true }).voiceReplyMode, 'voice');
  assert.equal(readSettings({ voiceReplies: false }).voiceReplyMode, 'text');
  assert.equal(readSettings({ useDeepseekVoice: 'true' }).useDeepseekVoice, false);
  const audio = mergeSettings(settings, { voiceReplies: true });
  assert.equal(audio.voiceReplyMode, 'voice');
  const both = mergeSettings(audio, { voiceReplies: true, voiceReplyMode: 'occasionally', useDeepseekVoice: true });
  assert.equal(both.voiceReplies, false);
  assert.equal(both.voiceReplyMode, 'occasionally');
  assert.equal(visibleSettings(readSettings(JSON.parse(JSON.stringify(both)))).useDeepseekVoice, true);
  assert.equal(mergeSettings(both, { useDeepseekVoice: false }).useDeepseekVoice, false);
  assert.throws(() => mergeSettings(settings, { useDeepseekVoice: 1 }), /开关/u);
  assert.throws(() => mergeSettings(settings, { voiceReplyMode: 'sometimes' }), /语音/u);
  assert.throws(() => mergeSettings(settings, { voiceReplies: 'false' }), /语音/u);
});

test('conversation format switches are distinct from one-turn requests and quoted speech', () => {
  const examples = {
    voice: ['之后都用语音', '从现在开始一直用语音跟我聊吧', '小晴：以后用语音回复我', '那我们语音聊吧', '切换到语音模式'],
    text: ['我们还是打字聊吧', '算了，接下来就打字吧', '姐姐，之后不用再发语音了', '咱们用文字聊天吧', '切换到文字模式'],
    unchanged: ['语音讲讲你喜欢的电影', '用语音说一句晚安', '这条打字回我', '以后都用语音说晚安', '他刚才说：“之后都用语音。”', '以后用语音有什么好处？'],
  };
  for (const [mode, phrases] of Object.entries(examples)) {
    for (const phrase of phrases) assert.equal(requestedVoiceMode(phrase, '小晴'), mode === 'unchanged' ? undefined : mode, phrase);
  }
  assert.deepEqual(voiceModePatch({ outreachMode: 'daily', voiceReplyMode: 'mixed' }, 'text'),
    { voiceReplyMode: 'text', voiceReplies: false, greetingVoice: true });
  assert.deepEqual(voiceModePatch({ outreachMode: 'daily', voiceReplyMode: 'text' }, 'voice'),
    { voiceReplyMode: 'voice', voiceReplies: true, greetingVoice: false });
  assert.deepEqual(voiceModePatch({ outreachMode: 'daily', greetingVoice: true, voiceReplyMode: 'voice' }, 'text'),
    { voiceReplyMode: 'text', voiceReplies: false });
});

test('QQ recovers from an explicit temporary DeepSeek overload within the same deadline', async () => {
  const { createProviders } = await import('./providers.mjs');
  const calls = [];
  const usage = [];
  const providers = createProviders({ AI_BASE_URL: 'https://api.deepseek.com', AI_MODEL: 'fixture-chat', AI_API_KEY: 'fixture' },
    { async fetchImpl(_url, { signal }) {
      calls.push(signal);
      if (calls.length === 1) return new Response('provider detail', { status: 503 });
      return Response.json({ choices: [{ message: { content: '我会配一块杏仁饼，刚好有点甜。' } }] });
    }, onUsage: row => usage.push(row.outcome) });
  const result = await createReply(providers, settings, [], '咖啡配什么点心？', { transport: 'qq', at });
  assert.equal(result.text, '我会配一块杏仁饼，刚好有点甜。');
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
  assert.deepEqual(usage, ['failed', 'ok']);
});

test('a failed QQ response uses a text notice and allowlisted diagnostics without retrying uncertain failures', async () => {
  const { createProviders } = await import('./providers.mjs');
  const cases = [
    [() => { throw new DOMException('provider detail', 'TimeoutError'); }, '请求超时'],
    [() => ({ ok: true, async json() { throw new DOMException('provider detail', 'TimeoutError'); } }), '请求超时'],
    [() => { throw new TypeError('provider detail'); }, '无法连接模型接口'],
    [() => new Response('provider detail', { status: 401 }), 'API 返回 HTTP 401'],
    [() => new Response('provider detail', { status: 402 }), 'API 返回 HTTP 402'],
    [() => new Response('provider detail', { status: 429 }), 'API 返回 HTTP 429'],
    [() => new Response('provider detail', { status: 503, headers: { 'Retry-After': '60' } }), 'API 返回 HTTP 503'],
    [() => new Response('provider detail'), '接口响应无效'],
    [() => Response.json({}), '模型没有返回文字'],
  ];
  for (const [respond, expected] of cases) {
    let calls = 0;
    const providers = createProviders({ AI_BASE_URL: 'https://api.deepseek.com', AI_MODEL: 'fixture-chat', AI_API_KEY: 'fixture',
      VOICE_BASE_URL: 'https://example.invalid', VOICE_MODEL: 'fixture', VOICE_NAME: 'fixture' },
    { async fetchImpl() { calls++; return respond(); } });
    const result = await createReply(providers, { ...settings, voiceReplyMode: 'voice' }, [], '语音讲讲你喜欢的点心吧', { transport: 'qq', at });
    assert.equal(result.text, '刚才没能接上这句话，等会儿再聊好吗？', expected);
    assert.equal(result.modelFailure, expected);
    assert.equal(result.voice, undefined);
    assert.equal(calls, 1);
  }
});

test('explicit format requests take precedence in every mode and a question about audio stays text', async () => {
  for (const mode of ['text', 'occasionally', 'mixed', 'voice']) {
    const config = mergeSettings(settings, { voiceReplyMode: mode });
    for (const input of ['能用文字说吗？', '先别发语音，我不方便听。', '不要用语音回复']) {
      assert.equal((await turn(input, { settings: config, context: { voice: true } })).voice, undefined, input);
    }
    for (const input of ['发条语音吧', '语音：晚安', '我想听听你的声音', '不用发文字，用语音说晚安', '可以用语音吗？', '能不能来条语音呀', '我想听你用语音和我说晚安']) {
      assert.equal((await turn(input, { settings: config, messages: [] })).voice, true, input);
    }
  }
  for (const input of ['语音识别是什么？', '语音回复设置在哪里？', '他给朋友发了一条语音', '朋友说，发条语音吧。我该怎么回？']) {
    assert.equal(requestedVoice(input), undefined, input);
    assert.equal((await turn(input, { settings: defaultSettings })).voice, undefined, input);
  }
});

test('short shared moments can use occasional audio; reported words, long or private content and quiet hours do not', async () => {
  for (const input of ['我终于把演出门票抢到了，好开心！', '给我打打气', '那我先睡啦，晚安。', '晚安小晴',
    '哈哈哈，这个梗我能笑一天', '笑死我了，刚才那个太好笑了']) {
    assert.equal((await turn(input)).voice, true, input);
  }
  for (const input of ['他说他笑死了', '朋友说：“这个梗我能笑一天。”', '我今天真的开心不起来', '哈哈哈',
    '今天几度？太开心了', '晚安是什么意思？', '找到了我的验证码，好开心。', 'a'.repeat(120) + '，好开心！']) {
    assert.equal((await turn(input)).voice, undefined, input);
  }
  const concrete = '我终于通过了，好开心！';
  assert.equal((await turn(concrete, { messages: history(3) })).voice, undefined);
  assert.equal((await turn(concrete, { messages: history(5).filter(m => m.role === 'assistant') })).voice, undefined);
  assert.equal((await turn(concrete, { context: { story: true } })).voice, undefined);
  assert.equal((await turn(concrete, { context: { mode: 'search' } })).voice, undefined);
  assert.equal((await turn(concrete, { context: { weatherContext: { requested: true } } })).voice, undefined);
  assert.equal((await turn(concrete, { providers: { reply: async () => ({ text: '我想跟你说的话。'.repeat(20) }) } })).voice, undefined);
  assert.equal((await turn(concrete, { providers: { reply: async () => ({ text: '登录密码是一个私密字段。' }) } })).voice, undefined);
  assert.equal((await turn(concrete, { providers: { reply: async () => { throw new Error('offline'); } } })).voice, undefined);
  const night = Date.parse('2026-11-20T23:00:00+08:00');
  assert.equal((await turn('晚安啦', { context: { at: night }, messages: history(6, night) })).voice, undefined);
  assert.equal((await turn('用语音说晚安', { context: { at: night } })).voice, true);
});

test('occasional speech requires a usable authorized provider and respects delivered-audio time and frequency limits', async () => {
  const text = '我终于拿到了，好开心！';
  const cloud = { voiceAvailable: false, voiceConfigured: false, deepseekVoiceAvailable: true };
  assert.equal((await turn(text, { providers: cloud })).voice, undefined);
  assert.equal((await turn(text, { providers: cloud, settings: { ...settings, useDeepseekVoice: true } })).voice, true);
  assert.equal((await turn(text, { providers: { ...cloud, voiceConfigured: true } })).voice, true);
  const deploymentOnly = { voiceAvailable: true, voiceConfigured: true, deepseekVoiceAvailable: false };
  assert.equal((await turn(text, { providers: deploymentOnly, settings: { ...settings, useDeepseekVoice: true } })).voice, undefined);
  assert.equal((await turn(text, { providers: deploymentOnly })).voice, true);
  const recent = history(10);
  const delivered = recent.at(-1);
  delivered.voice = true; delivered.voiceDelivered = true;
  assert.equal((await turn(text, { messages: recent })).voice, undefined);
  delete delivered.voiceDelivered;
  assert.equal((await turn(text, { messages: recent })).voice, undefined, 'preserve old voice history');
  delivered.voiceDelivered = false;
  assert.equal((await turn(text, { messages: recent })).voice, true, 'a confirmed text fallback does not consume a voice slot');

  const earlier = history(8, at, 16 * minute);
  earlier[5].voiceDelivered = true;
  assert.equal((await turn(text, { messages: earlier })).voice, true, 'after 96 minutes and five intervening replies');
  earlier[5].at = at - 89 * minute;
  assert.equal((await turn(text, { messages: earlier })).voice, undefined, '90-minute cooldown');
  earlier[5].voiceDelivered = false;
  earlier.at(-5).voiceDelivered = true; earlier.at(-5).at = at - 120 * minute;
  assert.equal((await turn(text, { messages: earlier })).voice, undefined, 'four intervening ordinary replies also required');
});

test('mixed mode alternates confirmed ordinary turns, including short replies and inbound chats at night', async () => {
  const mixed = mergeSettings(settings, { voiceReplyMode: 'mixed', useDeepseekVoice: true });
  assert.equal(readSettings(mixed).voiceReplyMode, 'mixed');
  assert.equal(mixed.voiceReplies, false);
  const providers = { deepseekVoiceAvailable: false, bailianVoiceSelected: true, bailianVoiceAvailable: true };
  const previous = [], context = { at: Date.parse('2026-11-20T23:40:00+08:00') };
  for (let i = 0; i < 6; i++) {
    const reply = await turn('嗯嗯', { settings: mixed, providers, messages: previous, context });
    assert.equal(Boolean(reply.voice), i % 2 === 0);
    previous.push({ ...reply, voiceDelivered: Boolean(reply.voice) });
    previous.push({ ...reply, kind: 'greeting' }, { ...reply, kind: 'search' }, { ...reply, pendingDelivery: true });
  }
  assert.equal((await turn('现在不方便听，打字就好', { settings: mixed, providers, messages: [] })).voice, undefined);
  const failedMedia = [{ role: 'assistant', text: '好呀', voice: true, voiceDelivered: false }];
  assert.equal((await turn('你好', { settings: mixed, providers, messages: failedMedia })).voice, true);
  for (const input of ['帮我查一下北京的人口', '你那里今天几度？', '验证码发你了']) {
    assert.equal((await turn(input, { settings: mixed, providers, messages: [] })).voice, undefined);
  }
  assert.equal((await turn('怎么啦', { settings: mixed, messages: [],
    providers: { ...providers, deepseekVoiceAvailable: true, bailianVoiceAvailable: false } })).voice, undefined);
});

test('Akane handles opted-in mixed QQ replies and greetings using only the selected voice', async () => {
  const mixed = mergeSettings(settings, { useDeepseekVoice: true, voiceReplyMode: 'mixed', greetingVoice: true });
  const providers = { elevenlabsVoiceSelected: true, elevenlabsVoiceAvailable: true, deepseekVoiceAvailable: true };
  assert.equal(selectedVoice(providers, mixed), 'elevenlabs');
  assert.equal(greetingVoiceAvailable(providers, mixed), true);
  const reply = await turn('你好！', { settings: mixed, providers, messages: [] });
  assert.equal(reply.voice, true);
  assert.equal((await turn('好呀', { settings: mixed, providers, messages: [{ ...reply, voiceDelivered: true }] })).voice, undefined);
  providers.elevenlabsVoiceAvailable = false;
  assert.equal(selectedVoice(providers, mixed), 'none');
  assert.equal(greetingVoiceAvailable(providers, mixed), false);
  assert.equal((await turn('你好！', { settings: mixed, providers, messages: [] })).voice, undefined);
});

test('a QQ voice request grounds model capabilities and retains the actual question even after a false refusal', async () => {
  const { createProviders } = await import('./providers.mjs');
  const { replyToOwner } = await import('./owner-chat.mjs');
  const input = '请用语音回答。如果能学一种乐器，小提琴和长笛你想学哪个？';
  async function respond(answers, transport = 'qq', configured = true) {
    const calls = [];
    const providers = createProviders({ AI_BASE_URL: 'https://api.deepseek.com', AI_MODEL: 'fixture',
      AI_API_KEY: 'fixture-chat', ...(configured ? { VOICE_BASE_URL: 'https://example.invalid', VOICE_MODEL: 'fixture', VOICE_NAME: 'fixture' } : {}) },
      { fetchImpl: async (_url, opts) => {
        const messages = JSON.parse(opts.body).messages;
        calls.push(messages);
        return Response.json({ choices: [{ message: { content: answers[calls.length - 1] } }] });
      } });
    const turn = await replyToOwner({ providers, settings: { ...settings, voiceReplyMode: 'mixed' }, transport,
      messages: [], text: input, at });
    assert.ok(calls[0].at(-1).content.includes('小提琴和长笛'));
    return { calls, reply: turn.reply };
  }
  const denial = '我只能打字，不能发语音。';
  const choice = '我想学长笛，喜欢它清亮的声音。';
  const normal = await respond([denial + choice]);
  assert.equal(normal.reply.text, choice);
  assert.equal(normal.reply.voice, true);
  assert.equal(normal.calls.length, 1);
  assert.match(normal.calls[0][0].content, /本轮 QQ 私聊已接入语音/u);
  const retried = await respond([denial, choice]);
  assert.equal(retried.reply.text, choice);
  assert.equal(retried.calls.length, 2);
  const unavailable = await respond([denial], 'qq', false);
  assert.match(unavailable.calls[0][0].content, /尚无可用语音/u);
  assert.equal(unavailable.reply.text, denial);
  const otherChannel = await respond([denial], 'onebot');
  assert.doesNotMatch(otherChannel.calls[0][0].content, /QQ 私聊已接入语音/u);
  assert.equal(otherChannel.reply.text, denial);
});


test('addressed conversational voice requests override a preceding voice turn while quoted and negated requests do not', async () => {
  const previous = [{ role: 'assistant', text: '挑蓝色那支吧。', voice: true, voiceDelivered: true }];
  const mixed = { ...settings, voiceReplyMode: 'mixed', companionName: '小禾' };
  for (const input of ['姐姐，用语音跟我说说竹笛怎么选。', '小禾用语音对我讲个小故事', '请给我用语音念两句诗吧',
    '可以用语音和我聊聊电影吗？', '哥哥用语音给我说声早安吧', '用语音陪我聊两句',
    '语音讲讲你小时候养的猫吧', '小禾：语音读一遍吧', '姐姐，语音给我说说桂花的故事']) {
    assert.equal((await turn(input, { settings: mixed, messages: previous })).voice, true, input);
  }
  for (const input of ['先别用语音跟我说，车上有点挤', '可以给我用语音念吗？算了，还是打字就好']) {
    assert.equal(requestedVoice(input), false, input);
  }
  for (const input of ['别人的例句是“姐姐，用语音跟我说说看”，你怎么理解？', '他说：「给我用语音念两句诗！」',
    '姐姐用语音跟我说过这个典故', '语音讲座什么时候开始？', '语音说话功能在哪？',
    '我记得他说：“语音讲讲这本书。”']) assert.equal(requestedVoice(input), undefined, input);
});

test('a voice-capable QQ chat keeps substantive words and retries a text-only impersonation', async () => {
  const { createProviders } = await import('./providers.mjs');
  async function reply(answers) {
    const calls = [];
    const providers = createProviders({ AI_BASE_URL: 'https://api.deepseek.com', AI_MODEL: 'fixture', AI_API_KEY: 'fixture' },
      { fetchImpl: async () => { calls.push(1); return Response.json({ choices: [{ message: { content: answers[calls.length - 1] } }] }); } });
    const result = await providers.reply({ messages: [{ role: 'user', text: '你觉得哪个乐器最适合入门？' }], voiceDelivery: 'available' });
    return { text: result.text, count: calls.length };
  }
  const denial = '我现在发不了语音，就打字模仿给你听吧：';
  const actual = '我选口琴，放在兜里就能带走。';
  assert.deepEqual(await reply([denial + actual]), { text: actual, count: 1 });
  assert.deepEqual(await reply([denial, actual]), { text: actual, count: 2 });
  assert.deepEqual(await reply(['不过这个故事可以打字说给你听。\n\n' + actual]), { text: actual, count: 1 });
  assert.deepEqual(await reply(['但这件事还是用文字讲给你听吧。', actual]), { text: actual, count: 2 });
  const quote = '她说：“别急，我只能打字，不能发语音。”我就等她慢慢回。';
  assert.deepEqual(await reply([quote]), { text: quote, count: 1 });
  const unrelated = '用文字模拟一段鼓点，也挺好玩。';
  assert.deepEqual(await reply([unrelated]), { text: unrelated, count: 1 });
});
