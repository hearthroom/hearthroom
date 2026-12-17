/**
 * Cosmetic catalog (appearance design V1.0 §5, §7). Static list, no table: keys are shared with
 * Harbor's reward items and the D1 owned mirror. Pass items list the row and level that unlock them;
 * ranking items are granted by hearthroom itself (member_cosmetics); sponsor items keep their
 * historical preference values as keys so stored selections stay valid.
 */
import { XMAS_2026 } from './xmas-2026';

/** pet is the desk pet's outfit: worn automatically while owned in season, never an equip choice. */
export type Slot = 'theme' | 'frame' | 'avatar' | 'banner' | 'name' | 'tag' | 'pet';
export interface Cosmetic {
  key: string; slot: Slot; motion: 'static' | 'animated'; rarity: 'common' | 'rare' | 'epic' | 'legendary' | 'unique';
  series: 'xmas2026' | 'sponsor'; asset: string; staticAsset?: string;
  /** A pass item without a level comes with the pass itself. */
  source: { kind: 'pass' | 'rank' | 'sponsor'; row?: 'free' | 'basic' | 'plus'; level?: number };
  /** Limited items stop being owned at this instant; items without it are permanent. */
  until?: string;
}

const art = (key: string) => `/cosmetics/xmas2026/${key}.webp`;
/** Names, tags and themes are CSS (themes are data-skin token sets), so they carry no image. */
const assetFor = (slot: Slot, key: string) => slot === 'name' || slot === 'tag' || slot === 'theme' ? '' : art(key);
const RARITY = { free: 'common', basic: 'rare', plus: 'epic' } as const;
const xmas = (key: string, slot: Slot, source: Cosmetic['source'], rarity?: Cosmetic['rarity']): Cosmetic => ({
  key, slot, motion: key.endsWith('_a') ? 'animated' : 'static', rarity: rarity ?? RARITY[source.row!], series: 'xmas2026', asset: assetFor(slot, key), source,
});
const pass = (row: 'free' | 'basic' | 'plus', level?: number) => ({ kind: 'pass' as const, row, ...(level ? { level } : {}) });
const sponsor = (key: string, slot: Slot): Cosmetic => ({ key, slot, motion: 'static', rarity: 'rare', series: 'sponsor', asset: slot === 'frame' ? art(key) : '', source: { kind: 'sponsor' } });

const LIST: Cosmetic[] = [
  // Free row (common)
  xmas('theme_xmas_red', 'theme', pass('free', 1)),
  xmas('avatar_xmas_chuchu', 'avatar', pass('free', 3)),
  xmas('frame_xmas_candy', 'frame', pass('free', 10)),
  // Basic row (static)
  xmas('theme_xmas_night', 'theme', pass('basic', 1)),
  xmas('avatar_xmas_cat', 'avatar', pass('basic', 2)),
  xmas('pet_xmas_suki', 'pet', pass('basic', 2)),
  xmas('frame_xmas_snow', 'frame', pass('basic', 3)),
  xmas('theme_xmas_warm', 'theme', pass('basic', 4)),
  xmas('banner_xmas_snowtown', 'banner', pass('basic', 6)),
  xmas('frame_xmas_holly', 'frame', pass('basic', 8)),
  xmas('avatar_xmas_suki', 'avatar', pass('basic', 9)),
  // Plus row (animated); ruby ring and gold satin banner are plus-only
  xmas('theme_xmas_red_a', 'theme', pass('plus', 1)),
  xmas('theme_xmas_night_a', 'theme', pass('plus', 1)),
  xmas('avatar_xmas_cat_a', 'avatar', pass('plus', 2)),
  xmas('frame_xmas_snow_a', 'frame', pass('plus', 3)),
  xmas('theme_xmas_warm_a', 'theme', pass('plus', 4)),
  xmas('banner_xmas_snowtown_a', 'banner', pass('plus', 6)),
  xmas('frame_xmas_ruby_a', 'frame', pass('plus', 8), 'legendary'),
  xmas('avatar_xmas_suki_a', 'avatar', pass('plus', 9)),
  xmas('banner_xmas_goldsatin_a', 'banner', pass('plus', 10), 'legendary'),
  // Limited name colours: one per paid pass, given with the pass and gone at XMAS_2026.nameEnd
  { ...xmas('name_xmas_frost', 'name', pass('basic')), until: XMAS_2026.nameEnd },
  // The key keeps its _a suffix because members already own it; the colour itself is a still gradient
  { ...xmas('name_xmas_holly_a', 'name', pass('plus')), motion: 'static', until: XMAS_2026.nameEnd },
  // Christmas pick top 10 (unique, granted by hearthroom)
  xmas('frame_xmas_crystal_a', 'frame', { kind: 'rank' }, 'unique'),
  xmas('tag_xmas_pick', 'tag', { kind: 'rank' }, 'unique'),
  // Existing Discord-supporter perks
  sponsor('hearth', 'frame'),
  sponsor('ember', 'name'),
  sponsor('aurora', 'name'),
  sponsor('glow', 'name'),
];
/**
 * Animated items with a static twin reuse the twin's art: the motion is a CSS layer drawn over it
 * (design §3), so asset and staticAsset are the same file.
 */
export const COSMETICS: readonly Cosmetic[] = LIST.map(c => {
  const still = c.key.slice(0, -2);
  return c.motion === 'animated' && c.asset && LIST.some(s => s.key === still) ? { ...c, asset: art(still), staticAsset: art(still) } : c;
});
const BY_KEY = new Map(COSMETICS.map(c => [c.key, c]));
/** Keys of limited items whose time is up at `now`. */
export const expiredCosmetics = (now = Date.now()): string[] => COSMETICS.filter(c => c.until && Date.parse(c.until) <= now).map(c => c.key);
export const cosmetic = (key: string | null | undefined): Cosmetic | undefined => key ? BY_KEY.get(key) : undefined;
