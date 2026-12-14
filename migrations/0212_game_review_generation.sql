-- A submission refreshes the generation of older active game reviews for its card.
-- Use a card lookup even when the submission has no game reviews.
CREATE INDEX card_game_reviews_active_by_card ON card_game_reviews(card_id)
  WHERE status IN ('pending', 'confirmed');
