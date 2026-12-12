-- Same lightweight normalization as the second-round cleanup, for existing
-- and future comments. The virtual column keeps the existing content intact.
ALTER TABLE comments ADD COLUMN checkin_normalized TEXT GENERATED ALWAYS AS (
  lower(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
    content,' ',''),char(10),''),char(13),''),char(9),''),'，',''),'。',''),',',''),'.',''),'！',''),'!',''),'？',''),'?',''),'…',''),'~',''),'～',''),
    '、',''),'　',''),'：',''),':',''),'；',''),';',''),'“',''),'”',''),'"',''),'''',''),'（',''),'）',''),'(',''),')',''),'【',''),'】',''),
    '「',''),'」',''),'『',''),'』',''),'《',''),'》',''),'-',''),'—',''),'_',''),'*',''),'#',''),'/',''),'\',''),'|',''),'·',''),'+',''),
    '=',''),'^',''),'<',''),'>',''),'[',''),']',''),'{',''),'}',''),'％',''),'%',''),'&',''),'@',''),char(65039),''),char(8205),''),char(8203),''))
) VIRTUAL;

-- Exact sentence lookups can seek to the next account and stop after four matches.
CREATE INDEX idx_comments_checkin_template ON comments (checkin_normalized, member_id, card_id)
  WHERE card_id > 0 AND post_id IS NULL AND workshop_id IS NULL
    AND root_id IS NULL AND parent_id IS NULL
    AND status = 'visible' AND deleted_at IS NULL AND length(checkin_normalized) BETWEEN 1 AND 80;
