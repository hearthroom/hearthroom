import type { Component } from "vue";

/**
 * 介紹頁元件的載入（main.ts 在根網址訪客版先載、RootPage 用）。
 * 先載好的話 RootPage 直接拿元件同步畫：伺服器寫的首屏換成元件時中間不會有一格空白（非同步元件即使模組已載入也要晚一拍）。
 */
let loaded: Component | null = null;
export const loadLanding = (): Promise<Component> => import("@/pages/LandingPage.vue").then((m) => (loaded = m.default));
export const landingLoaded = (): Component | null => loaded;
