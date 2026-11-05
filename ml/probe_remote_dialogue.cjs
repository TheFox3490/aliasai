// Real HTTP workflow on synthetic Russian WAVs. Writes only an isolated research profile.
const assert = require('node:assert/strict');
const { mkdir, readFile } = require('node:fs/promises');
const path = require('node:path');
const { DialogueStore } = require('../dist-electron/electron/dialogue-store.cjs');
const { ConversationController } = require('../dist-electron/electron/dialogue.cjs');
const { HttpChatEngine, readRemoteCredentials } = require('../dist-electron/electron/remote-chat.cjs');
const { httpAsr } = require('../dist-electron/electron/speech-http.cjs');
const { deepseekProfile, gemmaProfile, speechProfiles } = require('../dist-electron/shared/model-profiles.js');
const { inspectWav } = require('../dist-electron/shared/wav.js');

const root = path.resolve(__dirname, '..');
const mode = process.argv.includes('--audio') ? 'audio' : 'asr';
const directory = path.join(root, 'artifacts', `http-dialogue-${mode}-${Date.now()}`);
const chatProfile = mode === 'audio' ? { ...gemmaProfile, endpoint: process.env.ALIASAI_TEST_CHAT_URL ?? gemmaProfile.endpoint, maxTokens: 256 }
  : { ...deepseekProfile, reasoningEffort: 'low', maxTokens: 2048 };
const builtinAsr = speechProfiles.find(profile => profile.id === 'gigaam-v3-ctc');
const asr = { ...builtinAsr, endpoint: process.env.ALIASAI_TEST_ASR_URL ?? builtinAsr.endpoint };
const credentials = profile => profile.endpoint ? Promise.resolve({ key: '', endpoint: profile.endpoint }) : readRemoteCredentials(root);
const recordings = ['listening-eugene-48k-t4-compass-full.wav', 'adapted-eugene-48k-t4-short.wav'];

async function main() {
  await mkdir(directory, { recursive: true });
  const store = await DialogueStore.open(directory);
  const controller = new ConversationController(store, root, {
    asr: () => httpAsr({ credentials }, asr),
    chat: () => new HttpChatEngine(chatProfile, () => credentials(chatProfile), (url, options) => {
      const { messages } = JSON.parse(options.body);
      assert.ok(messages.filter(message => message.role === 'assistant').every(message => !('reasoning_content' in message) && !('reasoning_details' in message)));
      assert.ok(messages.filter(message => message.role === 'user').every(message => mode === 'audio'
        ? message.content[0].type === 'input_audio' : typeof message.content === 'string'));
      return fetch(url, options);
    }),
  });
  try {
    const dialogue = store.create({ mode, asr: asr.id, profileId: chatProfile.id, profile: chatProfile });
    for (const [index, file] of recordings.entries()) {
      const wav = await readFile(path.join(root, 'audio-examples', 'silero-tts-v5_6-ru', file));
      const metadata = { schemaVersion: 1, startedAt: new Date().toISOString(), stopReason: 'released', limitSeconds: 20,
        microphoneLabel: 'Синтетическая реплика Silero', requested: { deviceId: 'fixture', noiseSuppression: false, autoGainControl: false, echoCancellation: false },
        trackSettings: { sampleRate: inspectWav(wav).sampleRate }, audioContextSampleRate: inspectWav(wav).sampleRate };
      await controller.send({ dialogueId: dialogue.id, wav, metadata });
      const turn = store.get(dialogue.id).turns.at(-1);
      assert.equal(turn.status, 'completed', JSON.stringify(turn.failure ?? turn.error));
      assert.equal(turn.environment.contextTurnIds.length, index);
      assert.equal(turn.environment.chat.reasoningInputMessages, 0);
      assert.ok(turn.transcript.trim());
      console.log(JSON.stringify({ mode, turn: index + 1, reply: turn.reply, transcript: turn.transcript,
        savedReasoning: !!turn.reasoning_content, endpoint: turn.environment.chat.endpoint, elapsedMs: turn.timing.totalMs }));
    }
    console.log(`PASS: ${mode}, 2 turns, artifacts at ${directory}`);
  } finally { await controller.dispose(); store.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
