# Justificación técnica del backend

Material para la parte de la presentación «Justificación del backend y estructura de la API».

## Decisión

**NestJS 11 sobre Node.js con TypeScript**, en un **monolito modular**: una sola base de código que corre como dos procesos (la API y el worker) desde la misma imagen de Docker. Los datos están en **PostgreSQL** (con TypeORM y SQL parametrizado) y los archivos en **S3 y SQS**, que en desarrollo emula LocalStack.

## Por qué NestJS

| Necesidad del proyecto | Cómo la resuelve NestJS |
| --- | --- |
| Cuatro personas trabajando en paralelo sin pisarse | Cada funcionalidad es un **módulo** con sus rutas, su SQL y sus pruebas (`auth`, `permissions`, `shares`, `users`, `folders`, `files`, `uploads`, `worker`). Un módulo solo ve lo que otro **exporta**: las dependencias entre personas quedan escritas en el código y no solo acordadas. |
| `requireAuth` y `requirePermission(recurso, read\|edit)` separados y reutilizables | Son **guards** que se aplican con un decorador: `@RequireAuth()` y `@RequirePermission('folder', 'edit')`. La ruta declara qué exige y el guard lo hace cumplir antes del handler, sin repetir código. |
| Un único manejador de errores con el formato `{ code, message }` | Un **exception filter** global (`AllExceptionsFilter`) atrapa cualquier error, sea propio, de Nest, de Express o inesperado, y responde siempre con ese formato. Los 500 se registran en el log, pero al cliente nunca le llegan detalles internos. |
| Probar cada módulo sin levantar la base ni AWS | La **inyección de dependencias** permite reemplazar el repositorio, S3 o los permisos por versiones falsas en las pruebas unitarias. Una prueba verifica además que todo `AppModule` se arma sin base de datos (`src/app-module.spec.ts`). |
| API y worker con el mismo código de base de datos, S3 y SQS | El worker arranca con `NestFactory.createApplicationContext(WorkerModule)`: los mismos módulos, sin servidor HTTP. Por eso alcanza con **un solo Dockerfile** y cambia solo el comando de arranque. |
| Subidas grandes por streaming | Nest corre sobre **Express**, así que la carga puede leer el `multipart` directamente del request con `busboy` y escribirlo a disco sin guardar el archivo en memoria. |
| Mismo lenguaje que el frontend | TypeScript en los dos lados: los tipos de las respuestas (`FolderContents`, `FileView`, etc.) se pueden compartir con el frontend en React. |

## Alternativas consideradas

- **Express sin framework:** es más liviano, pero la estructura de módulos, la inyección de dependencias, los guards y el manejo de errores habría que construirlos a mano y acordar convenciones aparte. Con cuatro personas eso termina en estilos distintos por módulo.
- **Fastify:** es más rápido en benchmarks, pero el cuello de botella real es la red hacia S3 y la base, no el framework. Además, Nest puede cambiar a Fastify más adelante sin reescribir los módulos.
- **Frameworks de otros lenguajes (Spring Boot, Django o FastAPI):** son igual de capaces, pero agregan un segundo lenguaje al proyecto además del TypeScript del frontend.

## Decisiones de diseño de la API

- **Stateless con JWT:** ninguna petición depende de la anterior, así que la API puede tener varias réplicas detrás de NGINX.
- **Permisos en una sola consulta:** `getEffectivePermission` usa una CTE recursiva que sube por las carpetas padre. Así, compartir una carpeta da acceso a todo lo que contiene.
- **El dueño de una subcarpeta es el dueño de la carpeta padre:** todo el árbol pertenece a una sola persona. Si un editor crea una carpeta dentro de algo compartido, la carpeta queda a nombre del dueño, y revocar el share le quita el acceso a todo lo de adentro.
- **404 en vez de 403 cuando no hay ningún permiso:** así no se revela que un recurso ajeno existe. El 403 se usa solo cuando el usuario puede ver el recurso pero no modificarlo.
- **Primero la base y después el bucket:** al borrar, se elimina la fila y después el objeto. Si S3 falla queda un objeto huérfano (se registra en el log), pero nunca una fila que apunte a un archivo que ya no existe.
- **Descargas con URL firmada:** la API no transmite el archivo, sino que entrega una URL de S3 que vence en pocos minutos (`DOWNLOAD_URL_TTL_SECONDS`, 300 por defecto) y se firma con el host que ve el navegador (`S3_PUBLIC_ENDPOINT`).
- **Nombres únicos por carpeta, revisados en la base:** se usan los índices `UNIQUE` y un lock de la carpeta padre, de modo que dos peticiones simultáneas no pueden crear dos elementos con el mismo nombre.
- **Validación sin librerías mágicas:** cada módulo valida su body con funciones puras (`validateResourceName`, `validateCreateShare`, …) que se prueban por separado y siempre responden 400 con un `code` concreto.

## Estructura de la API

```
src/
├── main.ts / worker.ts   entradas de la API y del worker (misma imagen)
├── app.module.ts         une los módulos, el filtro de errores y el log de peticiones
├── common/               formato de errores, filtro global, logger, ids y nombres
├── infra/                configuración por variables de entorno, PostgreSQL, S3 y SQS
├── health/               GET /health
├── auth/                 registro, login, JWT y @RequireAuth           (C)
├── permissions/          permiso efectivo y @RequirePermission         (C)
├── shares/, users/       compartir, compartido conmigo y búsqueda      (C)
├── folders/              listar, crear, renombrar y eliminar carpetas  (B)
├── files/                renombrar, eliminar y descargar archivos      (B)
├── uploads/              subida por streaming, estado y cancelación    (D)
└── worker/               consumo de la cola SQS y subida a S3          (D)
```
