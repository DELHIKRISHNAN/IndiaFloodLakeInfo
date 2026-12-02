FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install

COPY requirements.txt ./
RUN pip3 install --no-cache-dir --break-system-packages duckdb pyarrow pandas numpy pytest || true

COPY . .
RUN npm run build

EXPOSE 3000
ENV NODE_ENV=production
CMD ["npx", "tsx", "server.ts"]
