'use strict';
const config = require('./config');

let blockedUntil = 0; // set when the provider answers 429

// Returns the model's text, or null on any problem. Callers must always have a fallback.
async function complete(system, user, { maxTokens = 80, timeoutMs = 4000 } = {}) {
  if (!config.llm.key || Date.now() < blockedUntil) return null;
  // gpt-oss models "think" first and that uses output tokens, so give them room.
  const reasoning = config.llm.model.includes('gpt-oss');
  try {
    const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llm.key}` },
      body: JSON.stringify({
        model: config.llm.model,
        temperature: 0.4,
        max_tokens: reasoning ? maxTokens + 500 : maxTokens,
        ...(reasoning && { reasoning_effort: 'low' }),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      if (res.status === 429) blockedUntil = Date.now() + 1000 * Math.min(Number(res.headers.get('retry-after')) || 30, 600);
      console.warn(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return null;
    }
    return (await res.json()).choices?.[0]?.message?.content?.trim() || null;
  } catch (err) {
    console.warn('LLM error:', err.message);
    return null;
  }
}

module.exports = { complete };
