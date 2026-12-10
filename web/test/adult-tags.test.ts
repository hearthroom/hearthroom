/**
 * 成人類型（2026-12-06）：偏好組＋蘿莉、正太、扶她，只給開了成人內容的人看。
 * 作者寫的標籤用目錄的五語名字比對；身分還不知道時當沒開。
 */
import { describe, expect, it } from "vitest";
import { ADULT_TAG_KEYS, isAdultTag, isAdultTagName, visibleCardTags } from "../../shared/tag-catalog";
import { adultTagsVisible } from "../src/lib/adult-consent";

describe("成人類型的判斷", () => {
  it("偏好組 14 顆加蘿莉、正太、扶她", () => {
    expect(ADULT_TAG_KEYS.size).toBe(17);
    for (const key of ["hypnosis", "ntr", "r18g", "humiliation", "loli", "shota", "futanari"]) expect(ADULT_TAG_KEYS.has(key)).toBe(true);
    for (const key of ["roleplay", "story", "onee-san", "yuri", "sfw"]) expect(ADULT_TAG_KEYS.has(key)).toBe(false);
  });

  it("五語名字、大小寫都認；目錄外的字不藏", () => {
    for (const name of ["調教&強迫", "调教&强迫", "Hypnosis", "ntr", "ロリ", "수간", " 蘿莉 "]) expect(isAdultTagName(name)).toBe(true);
    for (const name of ["劇情", "原創", "training", "secret"]) expect(isAdultTagName(name)).toBe(false);
    expect(isAdultTag("training")).toBe(true);
    expect(visibleCardTags(["劇情", "NTR", "原創", "蘿莉"], false)).toEqual(["劇情", "原創"]);
    expect(visibleCardTags(["劇情", "NTR"], true)).toEqual(["劇情", "NTR"]);
  });

  it("開關、年齡、聲明三樣都齊才看得到；不提供限制級的地區、還不知道身分都當沒開", () => {
    const member = (profile: Record<string, unknown>) => ({ me: { accountNumId: 1 }, profile }) as never;
    expect(adultTagsVisible(member({ showNsfw: true, ageVerified: true, adultConsent: true, countryRegion: "TW" }))).toBe(true);
    expect(adultTagsVisible(member({ showNsfw: true, ageVerified: true, adultConsent: false }))).toBe(false);
    expect(adultTagsVisible(member({ showNsfw: false, ageVerified: true, adultConsent: true }))).toBe(false);
    expect(adultTagsVisible(member({ showNsfw: true, ageVerified: true, adultConsent: true, countryRegion: "CN" }))).toBe(false);
    const guest = { me: null, profile: null } as never;
    expect(adultTagsVisible(guest)).toBe(false);
  });
});
