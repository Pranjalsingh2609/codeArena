# CodeArena backend image (used by Northflank or any container host)
FROM node:22-bookworm-slim

# Languages for "Run Code": Node.js is already here; add Python, C++ and Java
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 g++ openjdk-17-jdk-headless \
 && rm -rf /var/lib/apt/lists/*

# Unprivileged user that runs submitted code (cannot read the server's secrets)
RUN groupadd -g 10001 runner \
 && useradd -u 10001 -g runner -M -d /nonexistent -s /usr/sbin/nologin runner

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production \
    CODE_RUNNER=local \
    PORT=5000

EXPOSE 5000

CMD ["node", "server.js"]
