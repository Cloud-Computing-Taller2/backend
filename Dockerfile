# Una sola imagen para la API y el worker; solo cambia el comando de arranque:
#   API:     node dist/main.js     (por defecto, puerto 3000)
#   worker:  node dist/worker.js   (en el compose: command: ["node", "dist/worker.js"])

# --- Compilación ---
FROM node:26-alpine AS build
WORKDIR /app
RUN npm install --global pnpm@12

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN pnpm run build && pnpm prune --prod

# --- Imagen final: solo dist y dependencias de producción ---
FROM node:26-alpine
ENV NODE_ENV=production
WORKDIR /app

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

# Carpeta temporal de las cargas, compartida por la API y el worker con un
# volumen. Se crea aquí para que el volumen herede el dueño node.
RUN mkdir -p /data/uploads && chown node:node /data/uploads
USER node

EXPOSE 3000
CMD ["node", "dist/main.js"]
