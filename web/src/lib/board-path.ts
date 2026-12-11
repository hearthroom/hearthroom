import { LANDING_AT_ROOT } from "../../../shared/landing-switch";

/**
 * 榜單的路徑（不帶語言前綴）。根網址分流打開後榜單搬到 /discover；
 * 站內要「回榜單」的連結都走這裡，不要再直接寫 "/"。
 */
export const BOARD_PATH = LANDING_AT_ROOT ? "/discover" : "/";
