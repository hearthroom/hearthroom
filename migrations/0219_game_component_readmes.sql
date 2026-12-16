CREATE TABLE game_component_readmes (
  review_id TEXT NOT NULL REFERENCES game_component_versions(review_id) ON DELETE CASCADE,
  lang TEXT NOT NULL CHECK(lang IN ('default','zh-Hant','zh-Hans','en','ja','ko')),
  markdown TEXT NOT NULL,
  PRIMARY KEY (review_id, lang)
) WITHOUT ROWID;
