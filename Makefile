.PHONY: test test-integration build release proto bpf

test:
	CGO_ENABLED=0 go test ./...

test-integration:
	@test -n "$(ICPS_TEST_DATABASE_URL)" || { echo 'Set ICPS_TEST_DATABASE_URL to a PostgreSQL test database'; exit 1; }
	CGO_ENABLED=0 go test -count=1 ./panel/store

build:
	mkdir -p dist
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOAMD64=v1 go build -trimpath -ldflags='-s -w' -o dist/icps-agent ./agent/cmd/agent
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOAMD64=v1 go build -trimpath -ldflags='-s -w' -o dist/icps-panel ./panel/cmd/panel

release: build
	sh release.sh

proto:
	go run ./protocol/protogen

bpf:
	sh agent/network/build-bpf.sh
