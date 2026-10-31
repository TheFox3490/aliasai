import type { AliasApi } from '../shared/runtime';

declare global {
  interface Window {
    aliasAI: AliasApi;
  }
}
