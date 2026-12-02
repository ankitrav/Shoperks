// Real client for the advertiser and legal endpoints (same origin /api/admin, ID token from App Bridge).
import { req } from '../http';
import type { AdvertiserApi } from './types';

export const httpAdvertiserApi: AdvertiserApi = {
  legalCurrent: () => req('GET', '/legal/current'),
  acceptHostTerms: (version) => req('POST', '/host/terms', { version }),
  state: () => req('GET', '/advertiser/state'),
  enable: (body) => req('POST', '/advertiser/enable', body),
  refreshScopes: () => req('POST', '/advertiser/scopes/refresh'),
  setLearning: (on, version) => req('PUT', '/advertiser/consent', on ? { learning: true, version } : { learning: false }),
  saveBrand: (patch) => req('PUT', '/advertiser/brand', patch),
  offers: () => req('GET', '/advertiser/offers'),
  createOffer: (o) => req('POST', '/advertiser/offers', o),
  updateOffer: (id, o) => req('PATCH', `/advertiser/offers/${encodeURIComponent(id)}`, o),
  offerAction: (id, action) => req('POST', `/advertiser/offers/${encodeURIComponent(id)}/${action}`),
  lift: (id, range) =>
    req('GET', `/advertiser/offers/${encodeURIComponent(id)}/lift` + (range ? `?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}` : '')),
  guidance: (category) => req('GET', '/advertiser/guidance' + (category ? `?category=${encodeURIComponent(category)}` : '')),
};
