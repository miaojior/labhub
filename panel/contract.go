// Package panel contains the public read-only HTTP contract.
package panel

import _ "embed"

//go:embed openapi.yaml
var OpenAPI []byte
