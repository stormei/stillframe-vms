FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY platform ./platform
COPY web/static ./web/static
COPY web/src/review.js web/src/view.html web/src/style.css ./web/src/
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 STILLFRAME_DATA=/data
ENTRYPOINT ["python","platform/server.py","--bind","0.0.0.0"]
