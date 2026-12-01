/**
 * 遊玩頁現在這張卡（伺服器解析出的 roleId 與卡號），沙箱殼的網址用它取卡號（lib/stage-host 的 sandboxOptions）。
 * 放在模組層：舞台一份文件只裝一次，之後站內換頁再掛的遊玩頁是新的元件，不能靠第一次裝舞台時留下的閉包去讀。
 */
let playingCard: { roleId: string; number: string } | null = null;

export function setSandboxCard(card: { roleId: string; number: string } | null): void { playingCard = card; }

/** 只認設定的那個 roleId；對不上就回 null（殼退回這一版自己的 roleId 網址）。 */
export function playingCardOf(roleId: string): string | null {
  return roleId && playingCard?.roleId === roleId ? playingCard.number : null;
}
