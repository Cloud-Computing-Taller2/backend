-- Carpeta raíz «Mi unidad» para cada usuario.
--
-- Cada usuario tiene exactamente una carpeta con is_root = true y sin
-- carpeta padre. Lo que antes estaba en la raíz pasa a estar dentro de ella,
-- así que files.folder_id sigue siendo NOT NULL y los archivos sueltos van en
-- «Mi unidad». La API no deja renombrar, borrar ni compartir la raíz.

BEGIN;

ALTER TABLE folders
    ADD COLUMN is_root BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE folders
    ADD CONSTRAINT folders_root_has_no_parent CHECK (NOT is_root OR parent_id IS NULL);

-- Una raíz por usuario.
CREATE UNIQUE INDEX folders_one_root_per_owner
    ON folders (owner_id) WHERE is_root;

-- Sin el índice de nombres mientras se mueven las carpetas: si alguien ya
-- tenía una carpeta llamada «Mi unidad» en la raíz, chocaría con la nueva
-- hasta quedar dentro de ella.
DROP INDEX folders_unique_name_per_parent;

INSERT INTO folders (owner_id, parent_id, name, is_root)
SELECT id, NULL, 'Mi unidad', true
  FROM users
 ORDER BY id;

UPDATE folders f
   SET parent_id = r.id
  FROM folders r
 WHERE r.owner_id = f.owner_id
   AND r.is_root
   AND f.parent_id IS NULL
   AND NOT f.is_root;

CREATE UNIQUE INDEX folders_unique_name_per_parent
    ON folders (owner_id, COALESCE(parent_id, 0), name);

-- Los usuarios nuevos reciben su raíz en el mismo INSERT, venga del
-- registro o de cualquier otro lado.
CREATE FUNCTION create_root_folder() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO folders (owner_id, parent_id, name, is_root)
    VALUES (NEW.id, NULL, 'Mi unidad', true);
    RETURN NEW;
END;
$$;

CREATE TRIGGER users_create_root_folder
    AFTER INSERT ON users
    FOR EACH ROW EXECUTE FUNCTION create_root_folder();

COMMIT;
