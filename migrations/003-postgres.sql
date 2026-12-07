ALTER TABLE assignments ADD COLUMN price_currency TEXT;
UPDATE assignments SET price_currency='NGN' WHERE template='price';
