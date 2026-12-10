-- Which brand host's open API audience a stored credential belongs to. Existing rows
-- were all issued by Harbor; refresh moves them to Arkolink once that is switched on.
ALTER TABLE account_credentials ADD COLUMN audience TEXT NOT NULL DEFAULT 'harbor';
