FROM node:20-alpine

WORKDIR /app

# Install from the lockfile so image builds are reproducible
COPY package.json package-lock.json ./
RUN npm ci

# App code is bind-mounted over this in docker-compose during development
COPY . .

EXPOSE 3000

ENV PORT=3000

# Turbopack is the default in Next 16; binds to all interfaces for host access
CMD ["npx", "next", "dev", "-H", "0.0.0.0", "-p", "3000"]
