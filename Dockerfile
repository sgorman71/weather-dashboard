FROM python:3.15-slim

WORKDIR /app
COPY LICENSE.md app.py ./
COPY static ./static

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["python", "-c", "from urllib.request import urlopen; urlopen('http://127.0.0.1:8787/', timeout=3).close()"]
CMD ["python", "app.py"]
