import assert from 'node:assert/strict';
import test from 'node:test';
import { dueGreeting } from './greeting-schedule.mjs';
import { validGreeting } from './companion.mjs';
import { createGreeting } from './logic.mjs';
import { createProviders } from './providers.mjs';

const day = 86_400_000;
const anchor = Date.parse('2026-12-07T15:00:00+08:00');
const settings = { enabled: true, outreachMode: 'daily', timeZone: 'Asia/Shanghai',
  quietEnabled: true, quietStart: '23:00', quietEnd: '06:30' };
const messages = [
  { role: 'user', text: '今天吃了桂花糕。', at: anchor },
  { role: 'assistant', text: '是软糯的那种吗？', at: anchor + 500 },
];
const thread = { optedIn: true, lastUserAt: anchor, confirmedChatFor: anchor, messages };

test('daily requires a real conversation, consent and a full day since the latest user activity', () => {
  const send = (overrides, now = anchor + day) => dueGreeting({ ...thread, ...overrides }, settings, now);
  assert.equal(send({}, anchor + day - 1), null);
  assert.equal(send({}).reason, 'daily');
  assert.equal(send({ lastUserAt: anchor + 1 }), null);
  assert.equal(send({ confirmedChatFor: undefined }).reason, 'daily');
  assert.equal(send({ confirmedChatFor: undefined, messages: [messages[0], { ...messages[1], pendingDelivery: true }] }), null);
  assert.equal(send({ confirmedChatFor: undefined, messages: [messages[0], { ...messages[1], kind: 'search' }] }), null);
  assert.equal(send({ confirmedChatFor: 0 }), null);
  assert.equal(send({ optedIn: false }), null);
  assert.equal(send({ storyTurn: { mode: 'narrative' } }), null);
  assert.equal(send({ messages: [{ ...messages[0], text: '这阵子你别再给我发消息了。' }, messages[1]] }), null);
  assert.equal(send({ messages: [{ ...messages[0], text: '等我主动找你。' }, messages[1]] }), null);
  assert.equal(send({}, anchor + 34 * day).reason, 'daily');
});

test('daily keeps the last attempt through failed sends, restarts, new activity and quiet hours', () => {
  const attempt = anchor + day + 700;
  const saved = { ...thread, attemptedFor: anchor, followup: { anchor, stage: 1, at: attempt, delivered: false } };
  assert.equal(dueGreeting(saved, settings, attempt + day - 1), null);
  assert.equal(dueGreeting(saved, settings, attempt + day).reason, 'daily');
  assert.equal(dueGreeting({ ...saved, lastUserAt: anchor + 999 }, settings, attempt + day - 1), null);
  assert.equal(dueGreeting({ ...thread, attemptedFor: anchor }, settings, anchor + 2 * day), null);
  const switched = { ...settings, dailySince: anchor + day };
  assert.equal(dueGreeting({ ...thread, attemptedFor: anchor }, switched, anchor + 2 * day - 1), null);
  assert.equal(dueGreeting({ ...thread, attemptedFor: anchor }, switched, anchor + 2 * day).reason, 'daily');
  const delivered = { ...thread, messages: [...messages, { role: 'assistant', kind: 'greeting', at: attempt }] };
  assert.equal(dueGreeting(delivered, settings, attempt + day - 1), null);
  const midnight = Date.parse('2026-12-09T00:30:00+08:00');
  assert.equal(dueGreeting(thread, settings, midnight), null);
  assert.equal(dueGreeting(thread, settings, midnight + 6 * 3_600_000).reason, 'daily');

  // A local day can last 25 hours. Two sends 24 hours apart may still be on the same date.
  const us = { ...settings, quietEnabled: false, timeZone: 'America/New_York' };
  const first = Date.parse('2026-11-01T00:15:00-04:00');
  const dst = { ...saved, lastUserAt: first - day, followup: { ...saved.followup, at: first } };
  assert.equal(dueGreeting(dst, us, first + day), null);
  assert.equal(dueGreeting(dst, us, Date.parse('2026-11-02T00:00:00-05:00')).reason, 'daily');
});

test('daily prompts start fresh and replace replies that misrepresent an older conversation as current', async () => {
  let body;
  const providers = createProviders({ AI_BASE_URL: 'https://example.com/v1', AI_MODEL: 'fixture' }, {
    fetchImpl: async (_url, request) => {
      body = JSON.parse(request.body);
      return Response.json({ choices: [{ message: { content: '刚才那段我还想听呢。' } }] });
    },
  });
  const at = anchor + day;
  const previous = { role: 'assistant', kind: 'greeting', at: anchor - day, text: '今天有啥新鲜事呀？' };
  const result = await createGreeting(providers, settings, [previous, ...messages], {
    at, idleMinutes: 1440, followupPlan: dueGreeting(thread, settings, at),
  });
  const prompt = body.messages[0].content;
  assert.match(prompt, /新的闲聊开头/u);
  assert.match(prompt, /今天有啥新鲜事呀/u);
  assert.doesNotMatch(JSON.stringify(body), /桂花糕|刚才确实来回聊/u);
  assert.equal(result.kind, 'greeting');
  assert.ok(result.text);
  assert.doesNotMatch(result.text, /刚才|桂花糕/u);
  assert.notEqual(result.text, previous.text);
  const daily = { followupPlan: { reason: 'daily' } };
  assert.equal(validGreeting('你刚提到的那家店怎么样？', daily), null);
  assert.equal(validGreeting('刚刚想到个问题，绿豆糕你喜欢冰着吃吗？', daily), '刚刚想到个问题，绿豆糕你喜欢冰着吃吗？');
});
