package main

import (
	"strings"
	"testing"
)

// geoip.go 纯函数护栏：映射关系与 URL 拼接，防止手滑改坏桶名/版本。
func TestGeoipCountryMap(t *testing.T) {
	cn, ok := geoipCountries["cn"]
	if !ok || cn.DBFile != "geoip-cn.db" || cn.Bucket != "rs-cn-ip" || cn.Code != "cn" {
		t.Fatalf("cn 映射错误：%+v", cn)
	}
	hk, ok := geoipCountries["hk"]
	if !ok || hk.DBFile != "geoip.db" || hk.Bucket != "rs-hk-ip" || hk.Code != "hk" {
		t.Fatalf("hk 映射错误：%+v", hk)
	}
	// 桶名必须过现有白名单，否则写 NAS 会被 bucketRe 拒（这里只校验映射自身合法性）
	for _, c := range geoipCountries {
		if !bucketRe.MatchString(c.Bucket) {
			t.Errorf("桶名不合法：%s", c.Bucket)
		}
	}
	if len(geoipCountries) != 2 {
		t.Fatalf("地区数量应为 2（cn/hk），实为 %d", len(geoipCountries))
	}
}

func TestGeoipDownloadURL(t *testing.T) {
	cn := geoipDownloadURL(geoipCountries["cn"])
	hk := geoipDownloadURL(geoipCountries["hk"])
	if !strings.HasPrefix(cn, "https://github.com/SagerNet/sing-geoip/releases/download/"+geoipRelease+"/") {
		t.Errorf("cn URL 前缀错误：%s", cn)
	}
	if !strings.HasSuffix(cn, "/geoip-cn.db") {
		t.Errorf("cn URL 后缀错误：%s", cn)
	}
	if !strings.HasSuffix(hk, "/geoip.db") {
		t.Errorf("hk URL 后缀错误：%s", hk)
	}
	// 两个源不能指同一文件（CN 用小包、HK 用全量包）
	if cn == hk {
		t.Error("cn/hk 下载 URL 不应相同")
	}
}

func TestGeoipResultShape(t *testing.T) {
	// 结果结构字段非空校验（JSON tag 由编译期保证，这里防误删字段）
	r := geoipBucketResult{Country: "cn", Bucket: "rs-cn-ip", CIDRs: 8101, JSON: 216000, SRS: 200000, SHA256: "abc", Source: "直连"}
	if r.Country == "" || r.Bucket == "" || r.CIDRs <= 0 || r.SHA256 == "" {
		t.Fatalf("结果字段异常：%+v", r)
	}
}
