-- Quién subió cada archivo.
--
-- files.owner_id es el dueño de la carpeta destino, aunque suba otro usuario
-- con edit sobre ella; uploaded_by guarda a quien lo subió. Si ese usuario se
-- borra, el archivo sigue siendo del dueño y uploaded_by queda en NULL.

BEGIN;

ALTER TABLE files
    ADD COLUMN uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL;

-- Hasta ahora owner_id era quien subía.
UPDATE files SET uploaded_by = owner_id;

CREATE INDEX files_uploaded_by_idx ON files (uploaded_by);

COMMIT;
