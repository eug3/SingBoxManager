package main

import (
	"strings"
	"testing"
)

// 订阅目录派生：与规则桶目录同级，路径最后一段换成 subscribe
func TestSubscribeShareConfigSibling(t *testing.T) {
	cases := []struct {
		name  string
		mode  string
		in    ShareConfig
		want  string
		field string
	}{
		{"smb", "smb", ShareConfig{Mode: "smb", SMB: SMBConfig{Path: "WebEdit/rule-set"}}, "WebEdit/subscribe", "smb"},
		{"smb-with-slash", "smb", ShareConfig{Mode: "smb", SMB: SMBConfig{Path: "/WebEdit/rule-set/"}}, "WebEdit/subscribe", "smb"},
		{"sftp", "sftp", ShareConfig{Mode: "sftp", SFTP: SFTPConfig{Path: "/volume1/WebEdit/rule-set"}}, "/volume1/WebEdit/subscribe", "sftp"},
		{"local", "local", ShareConfig{Mode: "local", Local: LocalConfig{Dir: "/usr/local/share/vault-edit/rule-set"}},
			"/usr/local/share/vault-edit/subscribe", "local"},
	}
	for _, c := range cases {
		got := subscribeShareConfig(c.in)
		var path string
		switch c.field {
		case "smb":
			path = got.SMB.Path
		case "sftp":
			path = got.SFTP.Path
		case "local":
			path = got.Local.Dir
		}
		if path != c.want {
			t.Errorf("%s: 订阅目录 = %q，want %q", c.name, path, c.want)
		}
	}
}

// SUBSCRIBE_SUBDIR 换名 / SUBSCRIBE_STORE_PATH 整体指定
func TestSubscribeShareConfigOverrides(t *testing.T) {
	t.Setenv("SUBSCRIBE_SUBDIR", "cfg/subs")
	got := subscribeShareConfig(ShareConfig{Mode: "smb", SMB: SMBConfig{Path: "WebEdit/rule-set"}})
	if got.SMB.Path != "WebEdit/cfg/subs" {
		t.Errorf("SUBSCRIBE_SUBDIR 未生效：%q", got.SMB.Path)
	}
	t.Setenv("SUBSCRIBE_STORE_PATH", "Other/subs")
	got = subscribeShareConfig(ShareConfig{Mode: "smb", SMB: SMBConfig{Path: "WebEdit/rule-set"}})
	if got.SMB.Path != "Other/subs" {
		t.Errorf("SUBSCRIBE_STORE_PATH 未生效：%q", got.SMB.Path)
	}
}

// siblingPath 边界：无斜杠 / 空串
func TestSiblingPath(t *testing.T) {
	if got := siblingPath("rule-set", "subscribe"); got != "subscribe" {
		t.Errorf("无斜杠：%q", got)
	}
	if got := siblingPath("", "subscribe"); got != "subscribe" {
		t.Errorf("空串：%q", got)
	}
	if got := siblingPath("/a/b/c", "subscribe"); got != "/a/b/subscribe" {
		t.Errorf("多级：%q", got)
	}
}

// 默认订阅公开前缀不再指向 rule-set
func TestDefaultSubscribeBaseNotRuleSet(t *testing.T) {
	t.Setenv("SUBSCRIBE_BASE", "")
	got := subscribeBase()
	if strings.Contains(got, "/rule-set/") {
		t.Errorf("订阅前缀仍指向规则桶目录：%q", got)
	}
	if got != "https://router.guaishoudejia.com/subscribe/" {
		t.Errorf("默认订阅前缀 = %q", got)
	}
}
