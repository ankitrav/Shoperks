// Real or mock advertiser API, picked at build time like ../index.ts (the mock is stubbed out of production).
import { httpAdvertiserApi } from './http';
import { mockAdvertiserApi } from './mock';
import type { AdvertiserApi } from './types';

declare const __MOCK__: boolean;

export const advApi: AdvertiserApi = __MOCK__ ? mockAdvertiserApi : httpAdvertiserApi;
