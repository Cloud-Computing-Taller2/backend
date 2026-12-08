# Backend del clon de Drive

Es la API REST y el worker de cargas. Están hechos con NestJS 11 y TypeScript, sobre PostgreSQL, S3 y SQS (LocalStack en desarrollo). La justificación de las decisiones técnicas está en [docs/justificacion-tecnica.md](docs/justificacion-tecnica.md).

## Estructura

Es un monolito modular: cada carpeta de `src/` es un módulo con sus rutas, su SQL y sus pruebas.

| Módulo | Qué hace |
| --- | --- |
| `common/` | Formato de errores `{ code, message }`, filtro global, logger, validación de ids y nombres |
| `infra/` | Configuración por variables de entorno, conexión a PostgreSQL y clientes de S3 y SQS |
| `health/` | `GET /health` |
| `auth/`, `permissions/` | Registro, login con JWT, `@RequireAuth()` y `@RequirePermission(tipo, read\|edit)` |
| `shares/`, `users/` | Compartir, compartido conmigo y búsqueda de usuarios |
| `folders/`, `files/` | Carpetas, y renombrar, eliminar y descargar archivos |
| `uploads/`, `worker/` | Subida por streaming, cola SQS, worker, estado y cancelación |

## Desarrollo local

```bash
pnpm install
cp .env.example .env            # y completa JWT_SECRET: openssl rand -base64 48
docker compose -f dev/docker-compose.dev.yml up -d --wait   # PostgreSQL (5433) y LocalStack (4566)
pnpm start:dev                  # API en http://localhost:3000
pnpm start:worker:dev           # worker (otra terminal)
```

Los usuarios de prueba `alice`, `bob` y `carol` entran con `Password123!`.

## Docker

Hay una sola imagen para la API y el worker; lo único que cambia es el comando de arranque:

```bash
docker build -t driveclone-backend .
docker run --env-file .env -p 3000:3000 driveclone-backend            # API
docker run --env-file .env driveclone-backend node dist/worker.js     # worker
```

En el compose, la API y el worker deben compartir un volumen en `/data/uploads` (la carpeta temporal de las cargas).

## Pruebas

```bash
pnpm test                       # unitarias, sin servicios externos
pnpm test:e2e                   # e2e; las que necesitan servicios se saltan sin su variable
AUTH_E2E=1 UPLOADS_E2E=1 FILES_E2E=1 pnpm test:e2e --runInBand   # con PostgreSQL y LocalStack levantados
```

## Errores

Toda respuesta de error tiene la forma `{ "code": "FOLDER_NOT_FOUND", "message": "La carpeta no existe" }`. El `code` es estable y sirve para tomar decisiones en el frontend. El `message` está en español y se puede mostrar al usuario. Para lanzar uno desde cualquier módulo se usa `apiError(status, code, message)` de `src/common`.

Códigos generales: `VALIDATION_ERROR`, `INVALID_ID`, `INVALID_NAME`, `INVALID_JSON` (400), `UNAUTHENTICATED` (401), `FORBIDDEN` (403), `RESOURCE_NOT_FOUND`, `ROUTE_NOT_FOUND` (404), `DUPLICATE_NAME` (409), `PAYLOAD_TOO_LARGE` (413) e `INTERNAL_ERROR` (500).

## Carpetas y archivos

Todas las rutas piden `Authorization: Bearer <token>`. Si el usuario no tiene ningún permiso sobre un recurso, la respuesta es 404 (no se revela que existe). Si solo tiene `read` y la acción pide `edit`, la respuesta es 403.

Cada usuario tiene una carpeta raíz, «Mi unidad», que la base crea al insertar el usuario ([dev/db/004_root_folders.sql](dev/db/004_root_folders.sql)). Todas las demás carpetas y todos los archivos están dentro de ella, así que los archivos sueltos se suben a «Mi unidad» con su `id` como `folderId`. «Mi unidad» no se puede renombrar, eliminar ni compartir.

| Método y ruta | Permiso | Cuerpo | Respuesta |
| --- | --- | --- | --- |
| `GET /folders/root` | — | — | `200` contenido de «Mi unidad», con la misma forma que `contents` |
| `GET /folders` | — | — | `200` carpetas dentro de «Mi unidad» |
| `GET /folders/{id}/contents` | read | — | `200 { folder, ancestors, permission, folders, files }` |
| `POST /folders` | edit sobre `parentId` | `{ name, parentId? }` | `201` carpeta creada; sin `parentId` va a «Mi unidad» |
| `PATCH /folders/{id}` | edit | `{ name }` | `200` carpeta |
| `DELETE /folders/{id}` | edit | — | `204`; borra subcarpetas, archivos, shares y sus objetos del bucket |
| `PATCH /files/{id}` | edit | `{ name }` | `200` archivo; no cambia la `s3_key` |
| `DELETE /files/{id}` | edit | — | `204`; borra la fila y el objeto del bucket |
| `GET /files/{id}/download` | read | — | `200 { url, expiresIn, expiresAt }` |

Una carpeta tiene la forma `{ id, name, parentId, ownerId, isRoot, createdAt }`, con `isRoot` en `true` solo en «Mi unidad», y un archivo `{ id, name, folderId, contentType, sizeBytes, status, createdAt }`. En `permission` viene `owner`, `edit` o `read`, para que el frontend sepa qué botones mostrar. Los listados van ordenados por nombre y no incluyen las cargas canceladas.

`GET /folders` y `GET /folders/{id}/contents` agregan a cada carpeta y archivo:

- `owner: { id, username }`: su dueño. Un archivo subido por un editor puede tener un dueño distinto al de la carpeta.
- `shared`: `true` si tiene shares directos vigentes. No dice con quién; eso lo ve solo el dueño con `GET /shares`.

`ancestors: [{ id, name }]` es la ruta de navegación, desde «Mi unidad» hasta la carpeta padre, sin incluir la actual. En «Mi unidad» viene vacío. Solo incluye carpetas a las que el usuario tiene acceso. Si a alguien le compartieron solo una subcarpeta, al abrirla `ancestors` viene vacío y `folder.parentId` viene en `null`, para no revelar las carpetas de arriba. Dentro de ella, la ruta parte desde esa subcarpeta.

Errores propios de estas rutas:

- `DUPLICATE_NAME` (409): ya hay algo con ese nombre en la misma carpeta.
- `FOLDER_TOO_DEEP` (400): se superó el máximo de 64 carpetas anidadas.
- `ROOT_FOLDER_LOCKED` (403): se intentó renombrar, eliminar o compartir «Mi unidad».
- `EXTENSION_CHANGE_NOT_ALLOWED` (400): al renombrar un archivo no se puede cambiar su tipo.
- `FILE_NOT_READY` (409): la descarga se pidió antes de que termine la carga.
- `FOLDER_NOT_FOUND` y `FILE_NOT_FOUND` (404).

## Variables de entorno

Están todas documentadas en [.env.example](.env.example). Las que agrega el núcleo de la API son:

- `S3_PUBLIC_ENDPOINT`: host con que se firman las URLs de descarga; es el que ve el navegador.
- `DOWNLOAD_URL_TTL_SECONDS`: vigencia de esas URLs (300 por defecto, máximo 3600).
- `LOG_LEVEL`: nivel de detalle del log (`log` por defecto).
- `LOG_FORMAT=json`: escribe una línea JSON por mensaje.
