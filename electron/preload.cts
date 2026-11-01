import { contextBridge, ipcRenderer } from 'electron';
import type { AliasApi } from '../shared/runtime.js';

const api: AliasApi = {
  listDialogues: () => ipcRenderer.invoke('dialogue:list'),
  createDialogue: config => ipcRenderer.invoke('dialogue:create', config),
  getDialogue: id => ipcRenderer.invoke('dialogue:get', id),
  sendDialogue: request => ipcRenderer.invoke('dialogue:send', request),
  getDialogueStatus: () => ipcRenderer.invoke('dialogue:status'),
  cancelDialogue: () => ipcRenderer.invoke('dialogue:cancel'),
  readDialogueAudio: (dialogueId, turnId) => ipcRenderer.invoke('dialogue:audio', dialogueId, turnId),
  getRuntimeInfo: () => ipcRenderer.invoke('runtime:info'),
  saveRecording: (request) => ipcRenderer.invoke('recordings:save', request),
  openRecordingsFolder: () => ipcRenderer.invoke('recordings:open-folder'),
  listRecordings: (query) => ipcRenderer.invoke('catalog:list', query),
  getRecording: (id) => ipcRenderer.invoke('catalog:get', id),
  readRecordingAudio: (id) => ipcRenderer.invoke('catalog:audio', id),
  updateAnnotation: (update) => ipcRenderer.invoke('catalog:update', update),
  takeUnloadAction: () => ipcRenderer.invoke('app:unload-action'),
  transcribeRecording: (id, threads, model) => ipcRenderer.invoke('asr:transcribe', id, threads, model),
  listAsrRuns: (id, offset) => ipcRenderer.invoke('asr:list', id, offset),
  getAsrStatus: () => ipcRenderer.invoke('asr:status'),
  cancelAsr: () => ipcRenderer.invoke('asr:cancel'),
  listSessions: () => ipcRenderer.invoke('sessions:list'),
  createSession: input => ipcRenderer.invoke('sessions:create', input),
  updateSession: input => ipcRenderer.invoke('sessions:update', input),
  trashRecording: (id, trashed) => ipcRenderer.invoke('catalog:trash', id, trashed),
  startEvaluation: input => ipcRenderer.invoke('evaluation:start', input),
  getEvaluation: id => ipcRenderer.invoke('evaluation:get', id),
  listEvaluations: offset => ipcRenderer.invoke('evaluation:list', offset),
  getEvaluationStatus: () => ipcRenderer.invoke('evaluation:status'),
  cancelEvaluation: () => ipcRenderer.invoke('evaluation:cancel'),
};

contextBridge.exposeInMainWorld('aliasAI', api);
