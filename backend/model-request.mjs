export function chatCompletionBody(endpoint, model, messages, { deliberate = false } = {}) {
  const body = { model, messages, stream: false };
  if (new URL(endpoint).origin === 'https://api.deepseek.com') {
    // The opt-in reasoning setting is specific to these official models.
    const reason = deliberate && ['deepseek-flash', 'deepseek-v4-pro'].includes(model);
    body.thinking = { type: reason ? 'enabled' : 'disabled' };
    if (reason) body.reasoning_effort = 'low';
  }
  return JSON.stringify(body);
}

// Verification and live chat must agree on what counts as a deliverable reply.
// Ignore separate reasoning fields and strip leading reasoning blocks before
// clipping. An incomplete block must never be sent as the answer.
export function chatCompletionText(result) {
  const content = result?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') return '';
  let text = content.trimEnd().replace(/^[\s\p{Cf}]+/u, '');
  while (/^<(?:think|thinking|analysis)>/iu.test(text)) {
    const block = /^<(think|thinking|analysis)>[\s\S]*?<\/\1>[\s\p{Cf}]*/iu.exec(text);
    if (!block) return '';
    text = text.slice(block[0].length);
  }
  return text.slice(0, 1500);
}
