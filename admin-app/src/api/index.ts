// Picks the real or mock API at build time. __MOCK__ is a compile-time constant set by build.mjs,
// so the production bundle contains no fixtures or mock code.
import { httpApi } from './http';
import { mockApi } from './mock';
import type { AdminApi } from './types';

declare const __MOCK__: boolean;

export const MOCK = __MOCK__;
export const api: AdminApi = __MOCK__ ? mockApi : httpApi;
export { mockEditorOpened } from './mock';
