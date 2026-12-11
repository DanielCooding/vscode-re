FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm git && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY . .
# A plataforma injeta $PORT; o token vai por variável de ambiente/setup de secrets.
CMD ["sh", "-c", "python terminal_server.py --host 0.0.0.0 --port ${PORT:-8000}"]
