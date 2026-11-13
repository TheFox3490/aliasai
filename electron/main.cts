import { app, BrowserWindow, ipcMain, Menu, safeStorage, session, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RuntimeInfo } from '../shared/runtime.js';
import { RecordingCatalog } from './catalog.cjs';
import type { SaveRecordingRequest } from '../shared/recording.js';
import type { AnnotationUpdate, CatalogQuery, SessionInput, SessionUpdate } from '../shared/catalog.js';
import { AsrManager } from './asr-manager.cjs';
import { EvaluationManager } from './evaluation.cjs';
import type { EvaluationRequest } from '../shared/evaluation.js';
import type { AsrModel } from '../shared/asr.js';
import { DialogueStore } from './dialogue-store.cjs';
import { ConversationController, NullJudge } from './dialogue.cjs';
import type { DialogueConfig, DialogueSend, DialogueSpeech } from '../shared/dialogue.js';
import type { NormalizationConfig, StudioRequest } from '../shared/tts.js';
import type { ModelProfileInput } from '../shared/model-profiles.js';
import { gemmaProfileId, isChatProfile, profileRole, sameChatConnection } from '../shared/model-profiles.js';
import { ModelProfiles } from './model-profiles.cjs';
import { createChatEngine, SynthesisStudio } from './synthesis-studio.cjs';
import { captureAudioIssue } from '../shared/wav.js';
import { httpAsr } from './speech-http.cjs';

const pagePath = path.join(__dirname, '../../dist/index.html');
const pageUrl = pathToFileURL(pagePath).href;
let mainWindow: BrowserWindow | null = null;
let catalog: RecordingCatalog;
let asr: AsrManager;
let evaluation: EvaluationManager;
let dialogues: DialogueStore;
let conversation: ConversationController;
let profiles: ModelProfiles;
let studio: SynthesisStudio;
let closeRequested = false;

// One owner per profile: avoid duplicate resident CPU models and ambiguous interrupted runs.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (mainWindow?.isMinimized()) mainWindow.restore();
  mainWindow?.show(); mainWindow?.focus();
});

function assertSender(event: IpcMainInvokeEvent) {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pageUrl) {
    throw new Error('Unexpected IPC sender');
  }
}

function createWindow() {
  closeRequested = false;
  const window = new BrowserWindow({
    title: 'AliasAI',
    width: 1000,
    height: 720,
    minWidth: 700,
    minHeight: 600,
    backgroundColor: '#f5f5f4',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  mainWindow = window;
  window.on('close', () => { closeRequested = true; });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => {
    if (event.url !== pageUrl) event.preventDefault();
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('[AliasAI] Renderer stopped:', details.reason);
  });
  window.once('ready-to-show', () => {
    window.show();
    console.info('[AliasAI] Window ready');
  });
  window.on('closed', () => { mainWindow = null; });
  void window.loadFile(pagePath).catch((error: unknown) => {
    console.error('[AliasAI] Failed to load window:', error);
    app.exit(1);
  });
}

void app.whenReady().then(async () => {
  // Remove the native menu entirely: auto-hide still reveals it on Alt/Alt+Shift.
  Menu.setApplicationMenu(null);
  catalog = await RecordingCatalog.open(app.getPath('userData'));
  const root = path.join(__dirname, '../..'), userData = app.getPath('userData');
  profiles = new ModelProfiles(userData, root, {
    available: () => safeStorage.isAsyncEncryptionAvailable(), encrypt: key => safeStorage.encryptStringAsync(key),
    decrypt: async key => (await safeStorage.decryptStringAsync(key)).result,
  });
  const savedProfiles = profiles.list();
  dialogues = await DialogueStore.open(userData, id => savedProfiles.find(profile => profile.id === id));
  function asrProfile(id: string) {
    const profile = profiles.get(id);
    if (profileRole(profile) !== 'asr' || !profile.endpoint) throw new Error('Выберите HTTP-профиль распознавания.');
    return profile;
  }
  asr = new AsrManager(catalog, id => httpAsr(profiles, asrProfile(id)), (threads, model) => {
    const profile = asrProfile(model);
    return { pipeline: 'http-asr-v1', model, name: profile.name, endpoint: profile.endpoint!, modelId: profile.model, cpuThreads: threads, language: 'ru' };
  });
  evaluation = new EvaluationManager(catalog, asr);
  studio = new SynthesisStudio(root, userData, profiles);
  conversation = new ConversationController(dialogues, root, {
    asr: model => httpAsr(profiles, asrProfile(model)),
    chat: config => {
      const snapshot = config.profile!;
      return createChatEngine(profiles, snapshot, profile => {
        const current = profiles.get(profile.id);
        return sameChatConnection(current, profile) ? { ...profile, maxTokens: current.maxTokens,
          reasoningEffort: current.reasoningEffort, thinkingEnabled: current.thinkingEnabled, temperature: current.temperature, sampling: current.sampling,
          thinkingFormat: current.thinkingFormat, reasoningReplay: current.reasoningReplay, preserveThinking: current.preserveThinking } : profile;
      });
    },
  }, new NullJudge(), {
    async speak(text, signal, config, onNormalized) {
      const speech = config.speech;
      if (!speech || speech.model === 'off') return 'disabled';
      const normalized = await studio.normalize(text, speech.normalization, signal);
      onNormalized(normalized);
      const record = await studio.synthesize({ text: normalized.text, original: text, model: speech.model, voice: speech.voice, normalization: normalized, source: 'dialogue' }, signal);
      return { id: record.id, durationSeconds: record.durationSeconds, text: record.text, mime: record.mime };
    }, stop() {},
  });
  const researchAccess = () => {
    if (conversation.status().busy) throw new Error('Сначала остановите ответ в диалоге.');
    if (studio.busy) throw new Error('Сначала завершите синтез или проверку модели.');
    conversation.release();
  };
  ipcMain.handle('dialogue:list', event => { assertSender(event); return dialogues.list(); });
  ipcMain.handle('dialogue:get', (event, id: string) => {
    assertSender(event);
    const dialogue = dialogues.get(id);
    for (const turn of dialogue.turns) {
      if (!turn.normalization && turn.synthesis) turn.normalization = studio.savedNormalization(turn.synthesis.id);
    }
    return dialogue;
  });
  function dialogueConnection(config: DialogueConfig): DialogueConfig {
    const profile = profiles.get(config.profileId ?? gemmaProfileId);
    if (!isChatProfile(profile)) throw new Error('Выберите настроенный HTTP-профиль собеседника.');
    asrProfile(config.asr);
    return { mode: config.mode, asr: config.asr, speech: config.speech, profileId: profile.id, profile };
  }
  ipcMain.handle('dialogue:create', async (event, config: DialogueConfig) => {
    assertSender(event); await conversation.cancel(); conversation.release();
    return dialogues.create(dialogueConnection(config));
  });
  ipcMain.handle('dialogue:connection', (event, id: string, config: DialogueConfig) => {
    assertSender(event);
    if (conversation.status().busy) throw new Error('Дождитесь окончания реплики.');
    const dialogue = dialogues.updateConnection(id, dialogueConnection(config));
    conversation.release();
    return dialogue;
  });
  ipcMain.handle('dialogue:speech', (event, id: string, speech: DialogueSpeech) => {
    assertSender(event);
    if (conversation.status().busy) throw new Error('Дождитесь окончания реплики.');
    return dialogues.updateSpeech(id, speech);
  });
  ipcMain.handle('dialogue:status', event => { assertSender(event); return conversation.status(); });
  ipcMain.handle('dialogue:cancel', async event => { assertSender(event); await conversation.cancel(); });
  ipcMain.handle('dialogue:audio', async (event, id: string, turnId: string) => { assertSender(event); return (await dialogues.audio(id, turnId)).bytes; });
  function sendDialogue(request: DialogueSend) {
    if (studio.busy) throw new Error('Сначала завершите синтез или проверку модели.');
    if (asr.status().busy || evaluation.status()) throw new Error('Сначала завершите исследовательский прогон.');
    asr.stop(); return conversation.send(request);
  }
  ipcMain.handle('dialogue:send', (event, request: DialogueSend) => {
    assertSender(event); return sendDialogue(request);
  });
  ipcMain.handle('dialogue:retry', async (event, id: string, turnId: string) => {
    assertSender(event);
    const turn = dialogues.get(id).turns.at(-1);
    if (conversation.status().busy || !turn || turn.id !== turnId || !['failed', 'interrupted', 'cancelled'].includes(turn.status))
      throw new Error('Можно повторить последний незавершённый ход.');
    const { bytes, metadata } = await dialogues.audio(id, turnId);
    if (dialogues.get(id).turns.at(-1)?.id !== turnId) throw new Error('В диалоге уже есть более новый ход.');
    return sendDialogue({ dialogueId: id, wav: bytes, metadata });
  });
  const studioAccess = () => {
    if (conversation.status().busy || asr.status().busy || evaluation.status()) throw new Error('Дождитесь окончания диалога или исследования.');
    if (studio.busy) throw new Error('Дождитесь окончания операции или остановите её.');
  };
  ipcMain.handle('studio:normalize', (event, text: string, config: NormalizationConfig) => {
    assertSender(event); studioAccess();
    return studio.normalize(text, config);
  });
  ipcMain.handle('studio:synthesize', (event, input: StudioRequest) => { assertSender(event); studioAccess(); return studio.synthesize(input); });
  ipcMain.handle('studio:list', (event, offset?: number) => { assertSender(event); return studio.list(offset); });
  ipcMain.handle('studio:audio', (event, id: string) => { assertSender(event); return studio.audio(id); });
  ipcMain.handle('studio:cancel', async event => { assertSender(event); if (!conversation.status().busy) await studio.cancel(); });
  ipcMain.handle('models:list', event => { assertSender(event); return profiles.list(); });
  ipcMain.handle('models:save', (event, input: ModelProfileInput) => { assertSender(event); studioAccess(); return profiles.save(input); });
  ipcMain.handle('models:test', (event, id: string) => { assertSender(event); studioAccess(); conversation.release(); return studio.testProfile(id); });
  // Only the application's main document may access audio input. No camera or subframes.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const types = 'mediaTypes' in details ? details.mediaTypes : undefined;
    callback(contents === mainWindow?.webContents && contents.getURL() === pageUrl
      && details.isMainFrame && details.requestingUrl === pageUrl && permission === 'media'
      && !!types?.length && types.every(type => type === 'audio'));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
    return contents === mainWindow?.webContents && contents?.getURL() === pageUrl
      && details.isMainFrame && details.requestingUrl === pageUrl
      && permission === 'media' && details.mediaType === 'audio';
  });
  ipcMain.handle('runtime:info', (event): RuntimeInfo => {
    assertSender(event);
    console.info('[AliasAI] Runtime IPC OK');
    return {
      platform: process.platform,
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
    };
  });
  ipcMain.handle('recordings:save', async (event, request: SaveRecordingRequest) => {
    assertSender(event);
    const issue = captureAudioIssue(request?.wav);
    if (issue) throw new Error(issue);
    return catalog.save(request);
  });
  ipcMain.handle('catalog:list', (event, query?: CatalogQuery) => { assertSender(event); return catalog.list(query); });
  ipcMain.handle('catalog:get', (event, id: string) => { assertSender(event); return catalog.get(id); });
  ipcMain.handle('catalog:audio', (event, id: string) => { assertSender(event); return catalog.audio(id); });
  ipcMain.handle('catalog:update', (event, update: AnnotationUpdate) => { assertSender(event); return catalog.update(update); });
  ipcMain.handle('asr:transcribe', (event, id: string, threads: 4 | 8, model?: AsrModel) => { assertSender(event); if (evaluation.status()) throw new Error('Сначала завершите пакетную оценку.'); researchAccess(); return asr.transcribe(id, threads, model); });
  ipcMain.handle('asr:list', (event, id: string, offset?: number) => { assertSender(event); return catalog.listAsr(id, offset); });
  ipcMain.handle('asr:status', (event) => { assertSender(event); return asr.status(); });
  ipcMain.handle('asr:cancel', (event) => { assertSender(event); if (evaluation.status()) evaluation.cancel(); else asr.stop(); });
  ipcMain.handle('sessions:list', event => { assertSender(event); return catalog.sessions(); });
  ipcMain.handle('sessions:create', (event, input: SessionInput) => { assertSender(event); return catalog.createSession(input); });
  ipcMain.handle('sessions:update', (event, input: SessionUpdate) => { assertSender(event); return catalog.updateSession(input); });
  ipcMain.handle('catalog:trash', (event, id: string, trashed: boolean) => {
    assertSender(event);
    if (asr.status().recordingId === id || evaluation.contains(id)) throw new Error('Сначала остановите распознавание этой записи или её пакет.');
    return catalog.trash(id, trashed);
  });
  ipcMain.handle('evaluation:start', (event, input: EvaluationRequest) => { assertSender(event); researchAccess(); return evaluation.start(input); });
  ipcMain.handle('evaluation:get', (event, id: string) => { assertSender(event); return evaluation.get(id); });
  ipcMain.handle('evaluation:list', (event, offset?: number) => { assertSender(event); return evaluation.list(offset); });
  ipcMain.handle('evaluation:status', event => { assertSender(event); return evaluation.status(); });
  ipcMain.handle('evaluation:cancel', event => { assertSender(event); evaluation.cancel(); });
  ipcMain.handle('app:unload-action', (event) => {
    assertSender(event);
    const action = closeRequested ? 'close' : 'reload';
    closeRequested = false;
    return action;
  });
  ipcMain.handle('recordings:open-folder', async (event) => {
    assertSender(event);
    const directory = path.join(app.getPath('userData'), 'recordings');
    await mkdir(directory, { recursive: true });
    const error = await shell.openPath(directory);
    if (error) throw new Error(error);
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error: unknown) => {
  console.error('[AliasAI] Startup failed:', error);
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', event => {
  if (conversation?.status().busy || studio?.busy) { event.preventDefault(); void Promise.all([conversation?.cancel(), studio?.cancel()]).finally(() => app.quit()); }
});
app.on('will-quit', () => { conversation?.release(); studio?.close(); profiles?.close(); dialogues?.close(); evaluation?.dispose(); asr?.dispose(); catalog?.close(); });
