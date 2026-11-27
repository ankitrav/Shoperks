// Replaces ./mock.ts in production builds (see build.mjs), so no fixtures ship.
import type { AdminApi } from './types';
export const mockApi = null as unknown as AdminApi;
export function mockEditorOpened() {}
