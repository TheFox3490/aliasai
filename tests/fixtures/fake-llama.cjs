// HTTP/process boundary fixture: the engine still spawns, authenticates and cancels a real child.
const http = require('node:http');
const assert = require('node:assert/strict');
const arg = name => process.argv[process.argv.indexOf(name) + 1];
const thinking = !process.argv.includes('--chat-template-kwargs');
let requests = 0;
http.createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, `Bearer ${arg('--api-key')}`);
    let body = ''; for await (const chunk of req) body += chunk;
    const input = body ? JSON.parse(body) : null;
    let result;
    if (req.url === '/health') result = { status: 'ok' };
    else if (req.url === '/props') result = { modalities: { audio: true }, chat_template: 'fixture', default_generation_settings: { n_ctx: 65536, params: { temperature: 1, top_k: 64, top_p: .95, min_p: .05 } } };
    else if (req.url === '/apply-template') result = { prompt: thinking ? '<|think|>Тест' : 'Тест' };
    else if (req.url === '/v1/chat/completions') {
      if (process.env.FAKE_LLAMA_CHAT === '1') {
        assert.equal(input.messages[0].role, 'system'); assert.ok(input.messages.length >= 2);
        assert.equal(input.max_tokens, 512); assert.equal(input.cache_prompt, false);
        if (process.env.FAKE_LLAMA_STALL === '1') return;
        if (process.env.FAKE_LLAMA_EXIT === '1') { process.exit(9); return; }
        if (process.env.FAKE_LLAMA_CHAT_ERROR) {
          res.statusCode=process.env.FAKE_LLAMA_CHAT_ERROR==='context'?400:500;
          res.end(JSON.stringify({error:{type:process.env.FAKE_LLAMA_CHAT_ERROR==='context'?'exceed_context_size_error':'server_error',message:'Fixture failure'}}));return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'Анна, твой любимый цвет — зелёный.' } }], timings: { cache_n: 0 } })); return;
      }
      const content = input.messages[0].content;
      assert.equal(input.messages.length, 1); assert.equal(content.length, 2);
      assert.equal(content[1].type, 'input_audio'); assert.equal(content[1].input_audio.format, 'wav');
      assert.equal(Buffer.from(content[1].input_audio.data, 'base64').subarray(0, 4).toString(), 'RIFF');
      assert.equal(input.seed, 42); assert.equal(input.cache_prompt, false); assert.equal(input.reasoning_format, 'deepseek');
      requests++;
      if (process.env.FAKE_LLAMA_STALL === '1') return;
      result = { choices: [{ finish_reason: 'stop', message: { content: 'Это расшифровка.', ...(thinking ? { reasoning_content: 'Скрытое рассуждение' } : {}) } }], usage: { completion_tokens: 8, prompt_tokens_details: { cached_tokens: 0 } }, timings: { cache_n: 0, predicted_n: 8 }, fixtureRequests: requests };
    } else throw Error('Unexpected endpoint');
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(result));
  } catch (error) { res.statusCode = 500; res.end(error.stack); }
}).listen(Number(arg('--port')), '127.0.0.1');
