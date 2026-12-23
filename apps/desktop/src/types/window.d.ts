import type { UniTransApi } from '../../electron/preload';

declare global {
  interface Window {
    unitrans: UniTransApi;
  }
}

export {};
