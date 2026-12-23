package main

import (
	"errors"
	"reflect"
	"testing"

	"golang.org/x/crypto/ssh"
)

func TestSSHDialPreferIPv4(t *testing.T) {
	errRefused := errors.New("connect: connection refused")
	errAuth := errors.New("ssh: handshake failed: ssh: unable to authenticate, attempted methods [none password], no supported methods remain")

	tests := []struct {
		name      string
		fail4     error
		fail6     error
		wantNets  []string
		wantErr   string
		wantErrIs error
	}{
		{name: "IPv4 成功不尝试 IPv6", wantNets: []string{"tcp4"}},
		{name: "无 IPv4 时回退 IPv6", fail4: errRefused, wantNets: []string{"tcp4", "tcp6"}},
		{name: "IPv4 口令错不换地址族重试", fail4: errAuth, wantNets: []string{"tcp4"}, wantErrIs: errAuth},
		{name: "IPv4 连接失败后 IPv6 口令错直接返回", fail4: errRefused, fail6: errAuth, wantNets: []string{"tcp4", "tcp6"}, wantErrIs: errAuth},
		{name: "双栈均失败时保留两边原因", fail4: errRefused, fail6: errors.New("i/o timeout"), wantNets: []string{"tcp4", "tcp6"}, wantErr: "IPv4: connect: connection refused；IPv6: i/o timeout"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var gotNets []string
			dial := func(network, addr string, cfg *ssh.ClientConfig) (*ssh.Client, error) {
				if addr != "vps.example:22" {
					t.Fatalf("拨号地址异常：%q", addr)
				}
				gotNets = append(gotNets, network)
				switch network {
				case "tcp4":
					return nil, tc.fail4
				case "tcp6":
					return nil, tc.fail6
				default:
					t.Fatalf("只允许先 tcp4 后 tcp6，实际尝试 %q", network)
					return nil, nil
				}
			}
			_, err := sshDialPreferIPv4("vps.example:22", &ssh.ClientConfig{}, dial)
			if !reflect.DeepEqual(gotNets, tc.wantNets) {
				t.Fatalf("拨号顺序=%v，期望 %v", gotNets, tc.wantNets)
			}
			if tc.wantErrIs != nil {
				if !errors.Is(err, tc.wantErrIs) {
					t.Fatalf("错误=%v，期望原样返回 %v", err, tc.wantErrIs)
				}
				return
			}
			if tc.wantErr != "" {
				if err == nil || err.Error() != tc.wantErr {
					t.Fatalf("错误=%v，期望 %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("不应失败：%v", err)
			}
		})
	}
}

func TestIsSSHAuthError(t *testing.T) {
	for _, msg := range []string{
		"ssh: handshake failed: ssh: unable to authenticate, attempted methods [none password], no supported methods remain",
		"ssh: handshake failed: Permission denied (publickey,password)",
	} {
		if !isSSHAuthError(errors.New(msg)) {
			t.Fatalf("应识别为认证错误：%s", msg)
		}
	}
	for _, msg := range []string{"read: connection reset by peer", "EOF", "i/o timeout"} {
		if isSSHAuthError(errors.New(msg)) {
			t.Fatalf("不应识别为认证错误：%s", msg)
		}
	}
}
