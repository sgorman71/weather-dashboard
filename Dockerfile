FROM python:3.15-slim

WORKDIR /app
COPY app.py .
COPY static ./static

EXPOSE 8787
CMD ["python", "app.py"]
