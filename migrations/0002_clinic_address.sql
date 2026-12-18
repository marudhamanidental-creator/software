-- Full clinic address from the clinic's printed case file. Only replaces the original placeholder;
-- an address already edited in Settings is left alone.
UPDATE settings
SET value = json_set(value, '$.address', '728-B Periyar Mandram Building, Nethaji Road, Erode')
WHERE key = 'clinic' AND json_extract(value, '$.address') = 'Erode, Tamil Nadu';
