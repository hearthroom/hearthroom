/** Who gives the way back in after Back closed a card's full stage; see the stage's `stage.left` message. */
const STAGE_WAYS_BACK = new Set(["card", "platform", "none"]);

export function stageWayBack(value: unknown): string {
  return typeof value === "string" && STAGE_WAYS_BACK.has(value) ? value : "";
}
