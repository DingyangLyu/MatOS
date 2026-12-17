FROM node:24-bookworm
RUN npm install --global bun@1.3.14 && bun --version
WORKDIR /opt/matos
RUN mkdir -p /home/node/state /srv/projects /srv/assets /resource && chown node:node /opt/matos /home/node/state /resource
USER node
ENV NEXT_TELEMETRY_DISABLED=1
COPY --chown=node:node package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/home/node/.bun/install/cache,uid=1000,gid=1000 bun install --frozen-lockfile
COPY --chown=node:node bin/ bin/
COPY --chown=node:node src/ src/
COPY --chown=node:node scripts/ scripts/
COPY --chown=node:node vendor/ vendor/
COPY --chown=node:node distribution/ distribution/
COPY --chown=node:node preload.ts tsconfig.json ./
COPY --chown=node:node ui/ ui/
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    --mount=type=cache,target=/home/node/.local/share/pnpm/store,uid=1000,gid=1000 \
    bash scripts/matos-setup.sh
COPY team/start-workspace.sh team/export-assets.ts team/relay.mjs team/
ENTRYPOINT ["bash","team/start-workspace.sh"]
