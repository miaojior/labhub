// Command protogen runs the pinned Go Protocol Buffers plugins without a system protoc.
package main

import (
	"bytes"
	"context"
	"log"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/bufbuild/protocompile"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/types/pluginpb"
)

func main() {
	const source = "protocol/icps.proto"
	compiler := protocompile.Compiler{Resolver: &protocompile.SourceResolver{}}
	files, err := compiler.Compile(context.Background(), source)
	check(err)
	req := &pluginpb.CodeGeneratorRequest{
		FileToGenerate: []string{source},
		Parameter:      proto.String("paths=source_relative"),
		ProtoFile:      nil,
	}
	req.ProtoFile = append(req.ProtoFile, protodesc.ToFileDescriptorProto(files[0]))
	data, err := proto.Marshal(req)
	check(err)
	for _, plugin := range []string{
		"google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.11",
		"google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.6.0",
	} {
		cmd := exec.Command("go", "run", plugin)
		cmd.Stdin = bytes.NewReader(data)
		cmd.Stderr = os.Stderr
		out, err := cmd.Output()
		check(err)
		var response pluginpb.CodeGeneratorResponse
		check(proto.Unmarshal(out, &response))
		if response.GetError() != "" {
			log.Fatal(response.GetError())
		}
		for _, file := range response.File {
			path := filepath.Clean(file.GetName())
			if filepath.Dir(path) != "protocol" {
				log.Fatalf("unexpected generator output %q", path)
			}
			check(os.WriteFile(path, []byte(file.GetContent()), 0644))
		}
	}
}

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
