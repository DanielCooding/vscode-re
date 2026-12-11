FROM python:3.12-slim
WORKDIR /srv
COPY . .
# A plataforma injeta $PORT; o token vai por variável de ambiente/setup de secrets.
CMD ["sh", "-c", "python terminal_server.py --host 0.0.0.0 --port ${PORT:-8000}"]
