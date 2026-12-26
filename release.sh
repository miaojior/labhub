#!/bin/sh
set -eu

export GOOS=linux GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0
work=$(mktemp -d "$(pwd)/dist/.package-XXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM

go_root=$(go env GOROOT)
go_license="$go_root/LICENSE"
if [ ! -f "$go_license" ]; then
    go_license="$go_root/../LICENSE"
fi

package() {
    component=$1
    shift
    staging="$work/$component"
    mkdir -p "$staging/licenses"
    cp "dist/icps-$component" "$staging/"
    cp "$@" "$staging/"
    cp docs/deployment.md "$staging/"
    cp LICENSE "$staging/licenses/LabHub-LICENSE"
    if [ "$component" = agent ]; then
        cp agent/network/bpf/COPYING "$staging/licenses/bpf-GPL-2.0-only"
    fi
    cp "$go_license" "$staging/licenses/go-LICENSE"

    modules=$(go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Dir}}{{end}}{{end}}' "./$component/cmd/$component")
    printf '%s\n' "$modules" | sort -u | while IFS=' ' read -r module module_dir; do
        [ -n "$module" ] || continue
        prefix=$(printf '%s' "$module" | tr / _)
        for notice in "$module_dir"/LICENSE* "$module_dir"/NOTICE*; do
            [ -f "$notice" ] || continue
            install -m 0644 "$notice" "$staging/licenses/$prefix-$(basename "$notice")"
        done
    done

    COPYFILE_DISABLE=1 tar -czf "$work/icps-$component-linux-amd64.tar.gz" -C "$staging" .
    mv "$work/icps-$component-linux-amd64.tar.gz" dist/
}

package agent agent/agent.example.yaml agent/deploy/icps-agent.service
package panel panel/panel.example.yaml panel/openapi.yaml
