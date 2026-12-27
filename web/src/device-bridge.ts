/** 主站的 /device-bridge：只回答同一個站台的 device.，做什麼見 shared/device-bridge.ts。 */
import { clearStageStorage } from "@/lib/stage-storage";
import { noteSignOut } from "@/lib/signout-note";
import { pairedOrigin } from "../../shared/site-hosts";
import { DEVICE_USED, readItems, writeItems, type FromBridge, type ToBridge } from "../../shared/device-bridge";

const device = pairedOrigin(location.origin);
if (device?.startsWith("https://device.") && window.parent !== window) {
  const say = (message: FromBridge) => window.parent.postMessage(message, device);
  const stores = { local: localStorage, session: sessionStorage };
  window.addEventListener("message", async (event: MessageEvent<ToBridge>) => {
    if (event.origin !== device || event.source !== window.parent) return;
    const message = event.data;
    if (message?.t === "read") {
      // 直接打開 device. 網址的人沒有經過主站的遊玩頁，在這裡補記。
      try { localStorage.setItem(DEVICE_USED, "1"); } catch { /* 存不了就只有那邊知道 */ }
      say({ t: "state", items: readItems(stores) });
    }
    else if (message?.t === "write") {
      try { writeItems(stores, message.items); } catch { return; /* 存不下就不回報，對面留著自己那份 */ }
      say({ t: "done", id: message.id });
    } else if (message?.t === "signout") {
      noteSignOut();
      await clearStageStorage();
      say({ t: "done", id: message.id });
    }
  });
  say({ t: "ready" });
}
