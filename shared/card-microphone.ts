/**
 * What happened when a card asked for the microphone (first line), and why a recording ended
 * (second line). Fixed values only: the stage reports these and nothing about the card or player.
 */
const CARD_MICROPHONE_EVENTS = new Set([
  "allowed", "denied", "blocked", "unsupported", "no_gesture", "undeclared", "unanswered",
  "no_device", "failed_device", "failed_sound", "move_failed",
  "stop_card", "stop_player", "stop_hidden", "stop_device", "stop_left", "stop_fullscreen",
]);

export function cardMicrophoneEvent(value: unknown): string {
  return typeof value === "string" && CARD_MICROPHONE_EVENTS.has(value) ? value : "";
}
