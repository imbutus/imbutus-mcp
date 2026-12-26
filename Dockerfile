FROM node:20-alpine
WORKDIR /app
COPY package.json imbutus-mcp.js ./
ENTRYPOINT ["node", "imbutus-mcp.js"]
