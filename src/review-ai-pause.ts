import { NEW_CARD } from "./review";
import { HttpError } from "./types";

export const NEW_CARD_PAUSED = "review_ai_new_card_paused";

/** Same classification as the human queue. Check the setting within the guarded SQL statement. */
export const aiPausedFor = (s: string) => `(CASE WHEN EXISTS(
  SELECT 1 FROM community_settings WHERE key='review_ai_pause_new_cards' AND value='true'
) THEN ${NEW_CARD(s, true)} ELSE 0 END)`;

export const newCardPausedError = () => new HttpError(409, NEW_CARD_PAUSED);
