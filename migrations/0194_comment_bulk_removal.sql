-- 帳號層級的留言預覽、批次稽核及移除。已刪除的歷史留言不必讀入。
CREATE INDEX idx_comments_member_public ON comments(member_id)
WHERE status = 'visible' AND deleted_at IS NULL;
