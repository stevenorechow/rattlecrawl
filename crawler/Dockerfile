# rattlecrawl service image: REST API on :3002 and MCP at /mcp.
#
#   docker build -t rattlecrawl crawler
#   docker run -p 3002:3002 -e RATTLECRAWL_API_KEY=... -e ANTHROPIC_API_KEY=... rattlecrawl
#
# To use the Rattle-built extractor, copy the binary (and its proof.json) to
# /opt/rattlecrawl/ before building. Without it, the TypeScript extractor runs.

FROM mcr.microsoft.com/playwright:v1.63.0-noble AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm install --no-save typescript@5 @types/node@22
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npx tsc -p . && npm prune --omit=dev
COPY opt/ /opt/rattlecrawl/
ENV HOST=0.0.0.0 PORT=3002 NODE_ENV=production \
    RATTLECRAWL_CHROMIUM= \
    RATTLECRAWL_STATE_DIR=/var/lib/rattlecrawl
RUN mkdir -p /var/lib/rattlecrawl && chown pwuser /var/lib/rattlecrawl && \
    if [ -x /opt/rattlecrawl/rattlecrawl_extract ]; then echo "RATTLECRAWL_EXTRACTOR=/opt/rattlecrawl/rattlecrawl_extract" > /etc/rattlecrawl.env; fi
USER pwuser
EXPOSE 3002
CMD ["sh", "-c", "[ -f /etc/rattlecrawl.env ] && export $(cat /etc/rattlecrawl.env); exec node dist/cli.js serve"]
