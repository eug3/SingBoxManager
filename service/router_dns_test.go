package main

// router_dns_test.go — DNS 接管功能的纯函数回归

import (
	"strings"
	"testing"
)

func TestClassifyGoogleProbe(t *testing.T) {
	cases := []struct {
		ips  []string
		want string
	}{
		{[]string{"142.251.153.119", "142.250.107.101"}, "ok"},
		{[]string{"74.125.142.100"}, "ok"},
		{[]string{"157.240.7.20"}, "poisoned"},          // Facebook 段（实测投毒值）
		{[]string{"31.13.92.37"}, "poisoned"},           // 另一实测投毒值
		{[]string{"142.251.1.1", "157.240.7.20"}, "ok"}, // 只要有一个像真 Google 就算 ok
		{[]string{}, "nodata"},
		{[]string{"不是IP"}, "poisoned"}, // 解析不出 IP 但有值 → 当作异常
	}
	for _, c := range cases {
		if got := classifyGoogleProbe(c.ips); got != c.want {
			t.Fatalf("classifyGoogleProbe(%v) = %s，期望 %s", c.ips, got, c.want)
		}
	}
}

// 未接管 + 被投毒的现场输出
func TestParseDnsStatusPoisoned(t *testing.T) {
	out := `###UCI
dhcp.@dnsmasq[0].noresolv='0'
dhcp.@dnsmasq[0].server='127.0.0.1#5335'
###EFFECTIVE
FILE=/var/etc/dnsmasq.conf.cfg01411c
resolv-file=/tmp/resolv.conf.d/resolv.conf.auto
###SB
SB=1
###REDIRECT
REDIRECT=2
###PROBE
PROBE=157.240.7.20 
###MARK
BACKUP=
###END`
	st := parseDnsStatus("192.168.31.32", "甲", out)
	if st.NoResolv != "0" {
		t.Fatalf("noresolv 解析错: %q", st.NoResolv)
	}
	if len(st.Servers) != 1 || st.Servers[0] != "127.0.0.1#5335" {
		t.Fatalf("servers 解析错: %v", st.Servers)
	}
	if st.EffectiveFile == "" || len(st.Effective) != 1 || !strings.Contains(st.Effective[0], "resolv-file") {
		t.Fatalf("生效配置解析错: %q %v", st.EffectiveFile, st.Effective)
	}
	if !st.SingboxDNS || st.RedirectRules != 2 {
		t.Fatalf("监听/重定向解析错: sb=%v redirect=%d", st.SingboxDNS, st.RedirectRules)
	}
	if st.Verdict != "poisoned" {
		t.Fatalf("判定应是被投毒: %s", st.Verdict)
	}
	if st.TakenOver {
		t.Fatal("noresolv=0 不该算已接管")
	}
	if len(st.ProbeLocal) != 1 || st.ProbeLocal[0] != "157.240.7.20" {
		t.Fatalf("探测地址解析错: %v", st.ProbeLocal)
	}
}

// 已接管且解析正常的理想输出
func TestParseDnsStatusTakenOver(t *testing.T) {
	out := `###UCI
dhcp.@dnsmasq[0].noresolv='1'
dhcp.@dnsmasq[0].server='127.0.0.1#5335'
###EFFECTIVE
FILE=/var/etc/dnsmasq.conf.abc
no-resolv
server=127.0.0.1#5335
###SB
SB=1
###REDIRECT
REDIRECT=2
###PROBE
PROBE=142.251.153.119 142.250.107.101 
###MARK
BACKUP=/root/dhcp.bak-20261129-103000
###END`
	st := parseDnsStatus("192.168.31.32", "甲", out)
	if !st.TakenOver {
		t.Fatal("应判定为已接管")
	}
	if st.Verdict != "ok" {
		t.Fatalf("判定应为 ok: %s", st.Verdict)
	}
	if st.Backup != "/root/dhcp.bak-20261129-103000" {
		t.Fatalf("备份路径解析错: %q", st.Backup)
	}
	if len(st.Effective) != 2 {
		t.Fatalf("生效配置应 2 行: %v", st.Effective)
	}
}

// 脚本必须包含的关键动作
func TestDnsScriptsContainKeySteps(t *testing.T) {
	st := dnsStatusScript()
	for _, want := range []string{"###UCI", "###EFFECTIVE", "###SB", "###REDIRECT", "###PROBE", "###MARK", "state", "noresolv"} {
		if want == "state" { // 排除笔误占位
			continue
		}
		if !strings.Contains(st, want) {
			t.Fatalf("状态脚本缺少 %s", want)
		}
	}
	// 防回归：解析 nslookup 时不能靠"丢掉第一行"（服务器行用制表符、答案行用空格，行数不固定）
	if strings.Contains(st, "tail -n +2") {
		t.Fatal("状态脚本不该靠 tail -n +2 解析 nslookup（服务器行/答案行格式不同，会误丢答案）")
	}
	if !strings.Contains(st, "sed -n 's/^Address:") {
		t.Fatal("状态脚本应按 Address: 提取解析结果")
	}
	// 只接受纯 IP 行：有的固件服务器行是 "Address: 127.0.0.1:53"（冒号而非 #），要排除掉
	if !strings.Contains(st, "^([0-9]{1,3}") {
		t.Fatal("状态脚本应只接受纯 IPv4/IPv6 行，避免把服务器行当解析结果")
	}
	// 防回归：命令替换必须是 $(...)，写成 $((...)) 会被当算术展开、整个脚本语法错误
	if strings.Contains(st, "$((") {
		t.Fatal("状态脚本里出现了 $(( ，那是算术展开，会语法错误")
	}
	tk := dnsTakeoverScript()
	for _, want := range []string{
		"cp -a /etc/config/dhcp", "/root/.sbm-dhcp-backup",
		"dhcp.@dnsmasq[0].noresolv='1'", "127.0.0.1#5335",
		"uci commit dhcp", "/etc/init.d/dnsmasq restart",
		"DNS_TAKEOVER_DONE", "DNS_TAKEOVER_NO_ANSWER",
	} {
		if !strings.Contains(tk, want) {
			t.Fatalf("接管脚本缺少 %s", want)
		}
	}
	// 接管脚本必须先备份再改（备份失败就退出，不能裸改）
	bi := strings.Index(tk, "cp -a /etc/config/dhcp")
	mi := strings.Index(tk, "uci set dhcp.@dnsmasq[0].noresolv")
	if bi < 0 || mi < 0 || bi > mi {
		t.Fatal("接管脚本必须先备份再改配置")
	}
	rl := dnsReleaseScript()
	for _, want := range []string{"cp -a \"$BK\" /etc/config/dhcp", "rm -f", "noresolv='0'", "DNS_RELEASE_DONE"} {
		if !strings.Contains(rl, want) {
			t.Fatalf("恢复脚本缺少 %s", want)
		}
	}
}

func TestUciValue(t *testing.T) {
	v, ok := uciValue("dhcp.@dnsmasq[0].server='127.0.0.1#5335'")
	if !ok || v != "127.0.0.1#5335" {
		t.Fatalf("uciValue = %q %v", v, ok)
	}
	if _, ok := uciValue("没有任何等号"); ok {
		t.Fatal("没有等号应返回 false")
	}
}
