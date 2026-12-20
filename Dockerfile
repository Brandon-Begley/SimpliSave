FROM node:22-alpine AS ui
WORKDIR /ui
COPY ui/package*.json ./
RUN npm install --no-audit --no-fund
COPY ui/ .
RUN npm run build

FROM python:3.13-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends sqlite3 tzdata && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir fastapi==0.121.3 uvicorn==0.38.0 yoyo-migrations==9.0.0 cryptography==50.0.2
COPY server.py maintenance.py banking.py bank_routes.py finance.py household.py ./
COPY migrations migrations
COPY --from=ui /ui/dist static
RUN useradd --uid 10001 --no-create-home budget
USER budget
CMD ["uvicorn","server:app","--host","127.0.0.1","--port","8080","--no-proxy-headers","--no-access-log"]
