# rattlecrawl service image: REST API on :3002 and MCP at /mcp.
#
#   docker build -t rattlecrawl crawler
#   docker run -p 3002:3002 -e RATTLECRAWL_API_KEY=... -e ANTHROPIC_API_KEY=... rattlecrawl
#
# opt/ holds the proved Rattle extractor and its proof.json, which go to
# /opt/rattlecrawl/. If the binary is absent, the TypeScript extractor runs.

FROM mcr.microsoft.com/playwright:v1.63.0-noble AS base
WORKDIR /app
COPY package.json package-lock.json ./
# A build behind a TLS-inspecting proxy can pass its CA as a secret:
#   docker build --secret id=ca,src=/path/to/ca.crt ...
# The secret is optional, and is never stored in the image.
RUN --mount=type=secret,id=ca \
    if [ -s /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi && \
    npm ci --omit=dev --ignore-scripts && npm install --no-save typescript@5 @types/node@22
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN npx tsc -p . && npm prune --omit=dev
COPY opt/ /opt/rattlecrawl/
ENV HOST=0.0.0.0 PORT=3002 NODE_ENV=production \
    RATTLECRAWL_STATE_DIR=/var/lib/rattlecrawl
RUN mkdir -p /var/lib/rattlecrawl && chown pwuser /var/lib/rattlecrawl && \
    if [ -x /opt/rattlecrawl/rattlecrawl_extract ]; then echo "RATTLECRAWL_EXTRACTOR=/opt/rattlecrawl/rattlecrawl_extract" > /etc/rattlecrawl.env; fi
USER pwuser
EXPOSE 3002
# With -e RATTLECRAWL_FULL_BROWSER=1 the server runs under Xvfb, so the full
# browser has a display for its bot-check retry (see README, "Bot checks").
CMD ["sh", "-c", "[ -f /etc/rattlecrawl.env ] && export $(cat /etc/rattlecrawl.env); if [ \"$RATTLECRAWL_FULL_BROWSER\" = 1 ] && command -v xvfb-run >/dev/null; then exec xvfb-run -a node dist/cli.js serve; fi; exec node dist/cli.js serve"]
