package main

// router_config_write_test.go — 只写盘不重启的写入通道（设置为默认走这条路）

import (
	"strings"
	"testing"
)

func TestWriteScriptKeySteps(t *testing.T) {
	sc := writeScript("/tmp/vault-write-1.json", "abc123")
	for _, want := range []string{
		"cp -p \"$CFG\" \"$BK\"",   // 必须先备份
		"mv \"$CFG.tmp\" \"$CFG\"", // 原子安装候选（cp+chmod+mv）
		"sha256sum \"$CFG\"",       // 写完复核 sha
		"SHA_MISMATCH",             // 复核失败要报错
		"WRITTEN",                  // 成功标记
		"BACKUP=$BK",               // 回传备份路径
	} {
		if !strings.Contains(sc, want) {
			t.Fatalf("写入脚本缺少 %q", want)
		}
	}
	// 关键：这条通道**不能**重启服务（否则「设置为默认」会白断一次网）
	for _, no := range []string{"restart", "REBOOT", "STARTED"} {
		if strings.Contains(sc, no) {
			t.Fatalf("写入脚本不该出现 %q（只写盘不重启）", no)
		}
	}
	// 备份必须先于安装
	if strings.Index(sc, "cp -p \"$CFG\" \"$BK\"") > strings.Index(sc, "mv \"$CFG.tmp\"") {
		t.Fatal("必须先备份再安装")
	}
	// 回归：OpenWrt/GL.iNet 没有 install（2026-11-29 在 172 上实测报 "install: not found"）
	if strings.Contains(sc, "install -m") {
		t.Fatal("不该用 install：OpenWrt 固件没有该命令，要用 cp+chmod+mv")
	}
	// 路径与 sha 都要被安全引用（单引号包裹，防注入）
	if !strings.Contains(sc, "'/tmp/vault-write-1.json'") {
		t.Fatal("临时路径应被 shq 单引号包裹")
	}
	if !strings.Contains(sc, "'abc123'") {
		t.Fatal("sha 应被 shq 单引号包裹")
	}
}
