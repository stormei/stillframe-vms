FROM golang:1.25-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/stillframe ./cmd/stillframe
COPY internal ./internal
COPY web/assets.go ./web/
COPY web/static ./web/static
COPY web/src/review.js web/src/view.html web/src/style.css ./web/src/
RUN CGO_ENABLED=1 go build -trimpath -o /stillframe ./cmd/stillframe

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY --from=build /stillframe /usr/local/bin/stillframe
ENV STILLFRAME_DATA=/data
ENTRYPOINT ["stillframe","-bind","0.0.0.0"]
