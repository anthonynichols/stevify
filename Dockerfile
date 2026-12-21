FROM node:24-slim
LABEL org.opencontainers.image.source="https://github.com/anthonynichols/stevify" \
      org.opencontainers.image.description="Put your friend's face on every Plex audiobook cover — enforced every 15 minutes, forever." \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production NODE_NO_WARNINGS=1
EXPOSE 5318
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e 'fetch("http://127.0.0.1:" + (process.env.PORT || 5318) + "/healthz").then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'
CMD ["node", "src/index.ts"]
