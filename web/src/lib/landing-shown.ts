import { ref } from "vue";

/**
 * 介紹頁現在是否真的顯示著、是哪一份（/about 或根網址）。頁首的登入鈕據此記介紹頁事件；
 * 不看路由，因為根網址開了分流後，同一個 `/` 對帶榜單參數的訪客顯示的是榜單。
 */
export const landingShown = ref<"about" | "root" | null>(null);
