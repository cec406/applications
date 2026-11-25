# syntax=docker/dockerfile:1
#
# GrizzWorks — container image
# ----------------------------
# Build from the folder that holds the app (server.js, shared/, public/, lib/):
#
#   docker build -t ghcr.io/<owner>/grizzworks:latest .
#
# Run:
#
#   docker run -d --name grizzworks -p 4321:4321 \
#     -v grizzworks-data:/app/data ghcr.io/<owner>/grizzworks:latest
#
# The app has ZERO runtime dependencies — there is nothing to npm install.
FROM node:24-alpine

# tini forwards signals and reaps zombies, so `docker stop` reaches the app and
# it can flush the database before exiting.
RUN apk add --no-cache tini

WORKDIR /app

# Copy only what the server serves or imports.
COPY package.json server.js index.html display.html ./
COPY lib/ ./lib/
COPY shared/ ./shared/
COPY public/ ./public/

# Data lives in /app/data. Own it as the unprivileged "node" user and declare
# it as a volume so it survives container replacement and upgrades.
RUN mkdir -p /app/data && chown -R node:node /app

ENV NODE_ENV=production \
    PORT=4321 \
    HOST=0.0.0.0 \
    DATA_FILE=/app/data/db.json

USER node

EXPOSE 4321
VOLUME ["/app/data"]

# 200 from the API means the database loaded and the server is up.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4321)+'/api/state').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.js"]
