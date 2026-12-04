ALTER TABLE policy_versions
  ADD COLUMN public_contact text CHECK (public_contact IS NULL OR
    (kind = 'privacy_notice' AND length(public_contact) BETWEEN 3 AND 2048 AND public_contact !~ '[[:space:][:cntrl:]]')),
  ADD COLUMN allows_personal_material boolean NOT NULL DEFAULT false
    CHECK (NOT allows_personal_material OR kind IN
      ('private_story_storage','private_person_photo_storage','private_photo_storage','virtual_gift_storage'));

-- Earlier releases printed the reviewed contact in a fixed line in both
-- languages. Project that exact value without changing any document or receipt.
WITH existing AS (
  SELECT id, version,
    substring(split_part(document_zh_cn,E'\n',4) FROM '^隐私问题与权利请求的公开联系渠道：([^[:space:][:cntrl:]]+)$') AS zh,
    substring(split_part(document_en,E'\n',4) FROM '^Public contact for privacy questions and rights requests: ([^[:space:][:cntrl:]]+)$') AS en
  FROM policy_versions
  WHERE kind = 'privacy_notice' AND version >= 5
    AND split_part(document_zh_cn,E'\n',1) = '西界隐私政策 · 第 ' || version || ' 版'
    AND split_part(document_en,E'\n',1) = 'Elysium (Xijie) Privacy Policy · Version ' || version
)
UPDATE policy_versions p SET public_contact = existing.zh FROM existing
WHERE (p.id,p.version) = (existing.id,existing.version) AND existing.zh = existing.en
  AND length(existing.zh) <= 2048 AND (existing.zh LIKE 'https://%' OR existing.zh ~ '^[^@]+@[^@]+\.[^@]+$');
