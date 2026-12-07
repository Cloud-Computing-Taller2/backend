-- Compartir internamente con otro usuario: cada share tiene un destinatario.
-- token y expires_at se mantienen para no romper los links públicos.

BEGIN;

ALTER TABLE shares
    ADD COLUMN grantee_id BIGINT REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE shares ALTER COLUMN token DROP NOT NULL;

-- Destinatarios de los shares de 002_seed.sql, sin vencimiento para la demo.
UPDATE shares s
   SET grantee_id = u.id,
       expires_at = NULL
  FROM (VALUES
          ('share-alice-contrato',   'bob'),
          ('share-alice-fotos',      'carol'),
          ('share-bob-arquitectura', 'alice'),
          ('share-carol-notas',      'bob')
       ) AS seed (token, username)
  JOIN users u ON u.username = seed.username
 WHERE s.token = seed.token;

ALTER TABLE shares ALTER COLUMN grantee_id SET NOT NULL;

ALTER TABLE shares
    ADD CONSTRAINT shares_grantee_not_owner CHECK (grantee_id <> owner_id);

-- Un usuario recibe cada archivo o carpeta una sola vez.
CREATE UNIQUE INDEX shares_grantee_file_uidx
    ON shares (grantee_id, file_id) WHERE file_id IS NOT NULL;
CREATE UNIQUE INDEX shares_grantee_folder_uidx
    ON shares (grantee_id, folder_id) WHERE folder_id IS NOT NULL;

CREATE INDEX shares_grantee_idx ON shares (grantee_id);

COMMIT;
