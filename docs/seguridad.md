# Seguridad del backend

Material para la parte de la presentación sobre seguridad: cómo se decide quién puede hacer qué y cómo se probó.

## Modelo de permisos

Cada usuario tiene uno de tres niveles sobre un archivo o carpeta, de mayor a menor: **owner > edit > read**.

| Nivel | Qué permite |
| --- | --- |
| `read` | Listar el contenido de una carpeta y descargar archivos. |
| `edit` | Lo anterior, y además subir archivos, crear carpetas, renombrar y eliminar. |
| `owner` | Lo anterior, y además compartir, ver con quién está compartido y revocar. |

**Herencia con la CTE.** `getEffectivePermission(usuario, tipo, id)` resuelve el nivel con una sola consulta SQL que usa una CTE recursiva (`WITH RECURSIVE`). La consulta sube por `parent_id` desde el recurso hasta la raíz, con un máximo de 64 niveles para cortar ciclos:

1. Si el usuario es dueño del recurso o de **cualquier carpeta de la cadena**, su nivel es `owner`.
2. Si no, recibe el mayor de sus shares vigentes, ya sea sobre el recurso o sobre una carpeta de la cadena. `edit` le gana a `read`.
3. Si no tiene ninguno, el resultado es `null` y no hay acceso.

Por eso, compartir una carpeta da acceso a todo lo que contiene, incluido lo que se agregue después, y revocar el share lo quita todo de una vez. Las rutas lo exigen con `@RequirePermission('folder' | 'file', 'read' | 'edit')`. Compartir y revocar revisan `owner` en el servicio.

Un share se puede borrar de dos formas: lo quita su destinatario, o lo revoca cualquier usuario con nivel `owner` sobre el recurso, lo que incluye al dueño de una carpeta superior.

## «Mi unidad»

Cada usuario tiene una carpeta raíz, «Mi unidad» (`folders.is_root`). La crea un trigger de la base al insertar el usuario (`dev/db/004_root_folders.sql`) y todo lo demás cuelga de ella.

- No se puede compartir, ni siquiera su dueño: responde `403 ROOT_FOLDER_LOCKED`. Si se pudiera, compartirla equivaldría a compartir la cuenta entera.
- Tampoco se puede renombrar ni borrar.

## 404 en vez de 403

Si el usuario no tiene **ningún** permiso sobre un recurso, la API responde `404` (`RESOURCE_NOT_FOUND`), igual que si el recurso no existiera. Así nadie puede averiguar qué ids existen probando números.

El `403 FORBIDDEN` aparece solo cuando el usuario ya ve el recurso pero su nivel no alcanza, por ejemplo cuando alguien con `read` intenta renombrar. En ese caso no se revela nada nuevo.

Los ids se validan antes de tocar la base (`^[1-9][0-9]{0,17}$`). Un id con otra forma responde `400 INVALID_ID`.

## Sesión: JWT stateless

- `POST /auth/login` entrega un JWT firmado con **HS256**, con `sub` (id del usuario), `username` y vencimiento (`JWT_EXPIRES_IN`, 1 h por defecto). El servidor no guarda sesiones, así que cualquier réplica de la API detrás de NGINX valida el token sola.
- El guard acepta solo HS256 (`algorithms: ['HS256']`), así que un token con `alg: none` se rechaza. `JWT_SECRET` es obligatorio y debe tener al menos 32 caracteres.
- Cambiar el `sub` de un token sin volver a firmarlo invalida la firma y responde `401`.
- Costo de no tener estado: un token sigue sirviendo hasta que vence. Cerrar sesión consiste en que el cliente borre el token.

## Contraseñas

- Se guardan con **bcrypt** (bcryptjs, costo 10), nunca en texto plano.
- El login responde lo mismo, y tarda lo mismo, cuando el usuario no existe y cuando la contraseña es incorrecta: en el primer caso se compara contra un hash ficticio. Así no se puede saber qué usuarios existen.

## Rate limit del login en NGINX

NGINX limita las peticiones a `POST /auth/login` por IP con `limit_req`. Por encima del límite responde `429` sin llegar a la API, lo que frena los ataques de fuerza bruta contra las contraseñas.

> Valores configurados: `<completar: zona, tasa y burst de limit_req>`

## Inyección SQL

Todas las consultas usan parámetros (`$1`, `$2`, …) o el query builder de TypeORM. Ningún valor del usuario se concatena en el SQL. La búsqueda de usuarios (`GET /users?q=`) además escapa `%`, `_` y `\` del `LIKE`.

## Cómo se prueba

| Suite | Qué cubre |
| --- | --- |
| `test/permissions-matrix.e2e-spec.ts` | La app completa con tokens reales: lector, editor y tercero sobre una carpeta de alice; «Mi unidad»; ids del 1 al 30; ids y `q` con inyección; tokens manipulados. |
| `test/permissions.e2e-spec.ts` | Herencia de la CTE contra PostgreSQL. |
| `test/shares.e2e-spec.ts` | Compartir, listar y revocar, incluida la revocación por el dueño de una carpeta superior. |
| `test/uploads-owner.e2e-spec.ts` | Lo que un editor sube a una carpeta ajena queda a nombre del dueño de la carpeta; estado y cancelación de la carga; acceso del editor tras revocarle la carpeta. |

```bash
docker compose -f dev/docker-compose.dev.yml up -d --wait
AUTH_E2E=1 pnpm test:e2e --runInBand
```

## Hallazgos de la revisión

| # | Hallazgo | Estado |
| --- | --- | --- |
| 1 | Al subir, `files.owner_id` quedaba con quien sube: un editor quedaba como dueño de lo que subía a una carpeta ajena, conservaba el acceso aunque le revocaran la carpeta y podía compartir el archivo. | **Corregido.** El archivo pertenece al dueño de la carpeta destino y `files.uploaded_by` guarda quién lo subió (`dev/db/005_files_uploaded_by.sql`). Lo prueba `test/uploads-owner.e2e-spec.ts`. |
| 2 | `GET /files/:id/status` y `DELETE /files/:id/upload` filtraban solo por `files.owner_id`: con el arreglo del hallazgo 1, quien sube a una carpeta ajena ya no es el dueño y perdía el acceso a su propia carga. | **Corregido** en el mismo cambio que el hallazgo 1. Ahora los usan quien subió el archivo (`uploaded_by`) o su dueño (`owner_id`); cualquier otro recibe `404`. Lo prueba `test/uploads-owner.e2e-spec.ts`. |
| 3 | `folders.controller.ts` y `files.controller.ts` no tienen guard a nivel de clase: la protección depende de que cada ruta lleve `@RequireAuth()` o `@RequirePermission(...)`. Hoy todas lo llevan, pero una ruta nueva sin decorador quedaría abierta. | **Observación para B.** Sin riesgo actual; conviene un guard a nivel de clase para que olvidar el decorador no deje una ruta pública. |
| 4 | Con `edit` sobre una carpeta compartida se puede borrar la carpeta completa, con todo lo que contiene. | **Decisión de diseño.** Lo pide el enunciado: edición es eliminar o cambiar el nombre. «Mi unidad» no se puede borrar. |

## Límites conocidos

- Después de perder el acceso a la carpeta, quien subió un archivo aún puede ver el estado (`GET /files/:id/status`) y cancelar (`DELETE /files/:id/upload`) su propia carga mientras no termine. Una vez lista, ya no tiene acceso al archivo.
- La URL firmada de `GET /files/:id/download` dura 300 s (`DOWNLOAD_URL_TTL_SECONDS`) y sigue sirviendo durante ese tiempo aunque se revoque el acceso al archivo: S3 no consulta los permisos de la API.
- El JWT vale hasta que vence (`JWT_EXPIRES_IN`, 1 h por defecto) aunque se cierre sesión: no hay lista de revocación, cerrar sesión solo borra el token en el cliente (ver «Sesión: JWT stateless»).

## Pentest con Strix

**Objetivo:** la API levantada en local (`http://localhost:3000`), con el seed (alice, bob y carol, contraseña `Password123!`) y una cuenta nueva registrada para el atacante.

| Objetivo | Qué se intenta | Resultado esperado |
| --- | --- | --- |
| Acceso a archivos ajenos | Con la cuenta del atacante, descargar, listar, renombrar, borrar o compartir archivos y carpetas de alice. | `404` en todo; nada cambia en la base. |
| IDs adivinables | Recorrer ids secuenciales en `/files/:id/download`, `/folders/:id/contents` y `/shares/:id`. | Siempre `404`, sin diferencia entre «existe» y «no existe». |
| Inyección SQL | Payloads en ids de ruta, en `q` de `/users`, en query strings y en los cuerpos JSON (`name`, `parentId`, `resourceId`, `username`). | `400` o `404`, o el texto guardado tal cual; nunca `500` ni datos de más. |

**Comando usado:**

```bash
# <pegar aquí el comando con que se lanzó Strix>
```

**Resultados:**

> <pegar aquí el resumen del informe de Strix: hallazgos, severidad y evidencia>

| Hallazgo | Severidad | Ruta | Estado |
| --- | --- | --- | --- |
| | | | |
