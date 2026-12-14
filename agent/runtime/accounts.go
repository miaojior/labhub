package runtime

import (
	"context"
	"os/exec"
	"strconv"
	"strings"

	"icps-labhub/agent/disk"
	"icps-labhub/protocol"
)

type account struct {
	uid        uint32
	name, home string
}

func systemAccounts(ctx context.Context) ([]account, error) {
	output, err := exec.CommandContext(ctx, "getent", "passwd").Output()
	if err != nil {
		return nil, err
	}
	var accounts []account
	for line := range strings.SplitSeq(string(output), "\n") {
		fields := strings.SplitN(line, ":", 7)
		if len(fields) != 7 || fields[0] == "" {
			continue
		}
		uid, err := strconv.ParseUint(fields[2], 10, 32)
		if err == nil {
			accounts = append(accounts, account{uid: uint32(uid), name: text(fields[0]), home: fields[5]})
		}
	}
	return accounts, nil
}

func wireAccounts(accounts []account) []*protocol.Account {
	result := make([]*protocol.Account, 0, len(accounts))
	for _, a := range accounts {
		result = append(result, &protocol.Account{Uid: a.uid, Name: a.name})
	}
	return result
}

func diskAccounts(ctx context.Context) ([]disk.Account, error) {
	accounts, err := systemAccounts(ctx)
	if err != nil {
		return nil, err
	}
	result := make([]disk.Account, 0, len(accounts))
	for _, a := range accounts {
		result = append(result, disk.Account{UID: a.uid, HomePath: a.home})
	}
	return result, nil
}
