FROM golang:1.26-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY internal/alert internal/alert
COPY internal/config internal/config
COPY panel panel
COPY protocol protocol
RUN CGO_ENABLED=0 GOAMD64=v1 go build -trimpath -ldflags='-s -w' -o /icps-panel ./panel/cmd/panel

FROM scratch
COPY --from=build /icps-panel /icps-panel
USER 65532:65532
EXPOSE 8080 8443
ENTRYPOINT ["/icps-panel", "-config", "/etc/icps/panel.yaml"]
