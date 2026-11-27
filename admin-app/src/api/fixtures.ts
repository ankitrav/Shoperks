// Fixtures for mock mode. Category codes match supabase/migrations_v2_draft/002_categories_host_controls.sql.
import { Brand, Category, HostSettings, Shop } from './types';

export const CATEGORIES: Category[] = [
  ['fashion_apparel', 'Clothing'], ['footwear', 'Shoes'], ['jewelry_watches', 'Jewellery and watches'],
  ['bags_luggage', 'Bags and luggage'], ['eyewear', 'Eyewear'],
  ['beauty_skincare', 'Skincare'], ['beauty_makeup', 'Makeup'], ['haircare', 'Haircare'],
  ['fragrance', 'Fragrance'], ['grooming_personal_care', 'Grooming and personal care'],
  ['health_supplements', 'Health and supplements'], ['wellness_ayurveda', 'Wellness and ayurveda'],
  ['fitness_sports', 'Fitness and sports'],
  ['food_snacks', 'Food and snacks'], ['beverages', 'Coffee, tea and drinks'],
  ['home_decor', 'Home decor'], ['kitchen_dining', 'Kitchen and dining'], ['furniture', 'Furniture'],
  ['electronics', 'Electronics and gadgets'], ['mobile_accessories', 'Phone and laptop accessories'],
  ['baby_kids', 'Baby and kids'], ['toys_games', 'Toys and games'], ['pets', 'Pets'],
  ['books_stationery', 'Books and stationery'], ['art_crafts', 'Art and crafts'], ['gifts', 'Gifts'],
  ['other', 'Something else'],
].map(([code, label]) => ({ code, label }));

export const SHOP: Shop = {
  domain: 'pahadi-threads.myshopify.com',
  name: 'Pahadi Threads',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  categories: ['fashion_apparel'],
};

export const DEFAULT_SETTINGS: HostSettings = {
  offersEnabled: true,
  allowSameCategory: false,
  approvalMode: 'auto',
  maxOffers: 3,
  blockedCategories: [],
};

type BrandSeed = Omit<Brand, 'sameCategory' | 'visible' | 'reason'>;

export const BRANDS: BrandSeed[] = [
  { brandId: 'b_gulmohar', name: 'Gulmohar Candles', logo: null, tagline: '20% off hand-poured candles', categories: ['home_decor'], rule: 'allow' },
  { brandId: 'b_peaksip', name: 'Peak Sip Coffee', logo: null, tagline: 'Free sample pack on orders over ₹499', categories: ['beverages'], rule: null },
  { brandId: 'b_neem', name: 'Neem Leaf Care', logo: null, tagline: '15% off your first order', categories: ['beauty_skincare'], rule: null },
  { brandId: 'b_bluepine', name: 'Blue Pine Socks', logo: null, tagline: 'Buy 2 get 1 free', categories: ['fashion_apparel'], rule: null },
  { brandId: 'b_mitti', name: 'Mitti Mugs', logo: null, tagline: '₹150 off any mug set', categories: ['kitchen_dining'], rule: null },
  { brandId: 'b_honey', name: 'Pahadi Honey Co', logo: null, tagline: '10% off raw forest honey', categories: ['food_snacks'], rule: null },
  { brandId: 'b_glow', name: 'Glow Ritual', logo: null, tagline: 'Free lip balm with any order', categories: ['beauty_makeup', 'gifts'], rule: null },
  { brandId: 'b_trail', name: 'Trail Tails', logo: null, tagline: '₹200 off dog harnesses', categories: ['pets'], rule: 'block' },
  { brandId: 'b_kurta', name: 'Kurta Corner', logo: null, tagline: '12% off handloom kurtas', categories: ['fashion_apparel'], rule: null },
];

/** Deterministic pseudo random daily numbers so screenshots are stable. */
export function dailyMetrics(day: string): { impressions: number; clicks: number; claims: number; serves: number } {
  let h = 2166136261;
  for (let i = 0; i < day.length; i++) h = Math.imul(h ^ day.charCodeAt(i), 16777619);
  const r = ((h >>> 0) % 1000) / 1000;
  const dow = new Date(day + 'T00:00:00Z').getUTCDay();
  const impressions = Math.round(120 + r * 60 + (dow === 0 || dow === 6 ? 40 : 0));
  const clicks = Math.round(impressions * (0.16 + r * 0.06));
  const claims = Math.round(clicks * (0.38 + r * 0.12));
  return { impressions, clicks, claims, serves: clicks * 3 };
}
