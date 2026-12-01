FROM node:22-alpine AS build
WORKDIR /app
# Build 56 (remediation plan ARC-03): the locked dependency tree, so two builds of
# one release install exactly the same packages. npm ci refuses a lock that does
# not match package.json, which is the point.
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY . .
RUN npm run build
# Build 54 (Changes v17): the folders the running API reads beside its build, made
# sure to exist so the copies below never fail on a copy that lacks one.
RUN mkdir -p i18n award-packs docs/manuals

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# Build 40: pg_dump, for Administration, Backups (Back up now) on a server where the
# API runs in this container.
# Build 46 (Changes for Claude version 11): "pg_dump: error: aborting because of server
# version mismatch (server version: 18.6; pg_dump version: 16.16)". The council's database
# server had moved to PostgreSQL 18 while this image carried the version 16 client, and
# pg_dump refuses to dump a server newer than itself. The client now comes from the
# PostgreSQL project's own repository, newest version first: pg_dump 18 dumps a version
# 13 to 18 server, so the image keeps working whichever one the database runs.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi
COPY --from=build /app/dist ./dist
# Build 54 (Changes v17): the running API also reads these, beside dist. Before
# this only dist was copied, so on a server that runs the API in this container
# Languages found no list of the product's wording ("0 of 0", nothing to
# translate), the award packs were missing and the user manuals were empty.
#   i18n         the list of the product's wording, for translation
#   award-packs  the awards and rates the pay engine checks it is current with
#   docs         the user manuals and FAQs (a copy of docs/manuals, made by package.sh)
COPY --from=build /app/i18n ./i18n
COPY --from=build /app/award-packs ./award-packs
COPY --from=build /app/docs ./docs
EXPOSE 3000
CMD ["node", "dist/main.js"]
