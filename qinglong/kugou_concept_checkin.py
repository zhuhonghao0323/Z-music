#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
酷狗概念版每日签到（青龙面板脚本）

功能
  1. 领取「听歌领一天 VIP」（/youth/v1/recharge/receive_vip_listen_song）
  2. 上报听歌（/youth/v2/report/listen_song）拿听歌奖励
  3. 查询概念版会员到期时间（/v1/get_union_vip）

定时
  青龙「定时规则」填：  0 0 * * *
  脚本启动后会先随机等待 0~3600 秒再执行，
  等价于每天 00:00~01:00 之间的一个随机时间点。
  如需固定立即执行：环境变量 KUGOU_RANDOM_DELAY=0

环境变量（青龙 → 环境变量）
  KUGOU_COOKIE      必填，酷狗概念版的完整 Cookie
                    需含 token、userid、mid、dfid（缺 dfid 会报签名校验失败 20006）
  KUGOU_RANDOM_DELAY 选填，默认 1；设为 0 表示不随机等待

依赖：仅标准库，无需 pip 安装。

说明：广告上报换 VIP 属于广告欺诈，本脚本不做。
"""

import hashlib
import json
import os
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

GATEWAY = "https://gateway.kugou.com"
VIP_HOST = "https://kugouvip.kugou.com"
APPID = "3116"
CLIENTVER = "11440"
SALT = "LnT6xpN3khm36zse0QzvmgTZ3waWdRSA"
UA = "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi"
LISTEN_SONG_ID = 666075191


def log(*args):
    print("[kugou-concept]", *args, flush=True)


def parse_cookie(text):
    jar = {}
    for part in str(text or "").split(";"):
        part = part.strip()
        if not part:
            continue
        idx = part.find("=")
        if idx > 0:
            jar[part[:idx].strip()] = part[idx + 1:].strip()
    return jar


def md5(text):
    return hashlib.md5(text.encode("utf-8")).hexdigest()


def sign(params, data=""):
    body = "".join(
        "%s=%s" % (key, json.dumps(params[key], separators=(",", ":")) if isinstance(params[key], (dict, list)) else params[key])
        for key in sorted(params)
    )
    return md5("%s%s%s%s" % (SALT, body, data, SALT))


class Kugou:
    def __init__(self, cookie):
        jar = parse_cookie(cookie)
        self.token = jar.get("token", "")
        self.userid = jar.get("userid", "")
        self.mid = jar.get("mid", "")
        self.dfid = jar.get("dfid", "-")

    def call(self, path, method="GET", params=None, data=None, host=GATEWAY, content_type=None, timeout=20):
        query = {
            "dfid": self.dfid,
            "mid": self.mid,
            "uuid": "-",
            "appid": APPID,
            "clientver": CLIENTVER,
            "clienttime": int(time.time()),
        }
        if self.token:
            query["token"] = self.token
        if self.userid:
            query["userid"] = self.userid
        if params:
            query.update(params)

        data_str = json.dumps(data, separators=(",", ":")) if data is not None else ""
        query["signature"] = sign(query, data_str)

        url = "%s%s?%s" % (host, path, urllib.parse.urlencode(query, safe="-_.~"))
        headers = {
            "dfid": self.dfid,
            "clienttime": str(query["clienttime"]),
            "mid": self.mid,
            "kg-rc": "1",
            "kg-thash": "5d816a0",
            "kg-rec": "1",
            "kg-rf": "B9EDA08A64250DEFFBCADDEE00F8F25F",
            "User-Agent": UA,
            "Cookie": "; ".join(
                ["KUGOU_API_PLATFORM=lite"]
                + ([f"token={self.token}"] if self.token else [])
                + ([f"userid={self.userid}"] if self.userid else [])
                + [f"appid={APPID}", f"clientver={CLIENTVER}"]
                + ([f"dfid={self.dfid}"] if self.dfid and self.dfid != "-" else [])
                + ([f"mid={self.mid}"] if self.mid else [])
            ),
        }
        if content_type:
            headers["Content-Type"] = content_type
        body = data_str.encode("utf-8") if data_str else None
        req = urllib.request.Request(url, data=body, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                text = resp.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as err:
            text = err.read().decode("utf-8", "replace")
        except Exception as err:  # 网络问题
            return {"__error": str(err)}
        try:
            return json.loads(text) if text else {}
        except json.JSONDecodeError:
            return {"__raw": text[:300]}

    @staticmethod
    def code(payload):
        for key in ("error_code", "errcode", "code"):
            if key in payload:
                return str(payload.get(key))
        return ""

    def receive_day_vip(self):
        today = datetime.now().strftime("%Y-%m-%d")
        res = self.call(
            "/youth/v1/recharge/receive_vip_listen_song",
            method="POST",
            params={"source_id": 90139, "receive_day": today},
            content_type="application/x-www-form-urlencoded",
        )
        code = self.code(res)
        msg = res.get("error_msg") or res.get("msg") or ""
        if res.get("status") == 1 or code in ("0", "1"):
            return True, msg or "领取一天 VIP 成功"
        if code == "131001":
            return True, "今天的一天 VIP 已领取"
        if code in ("51002", "20018", "20017", "20006"):
            return False, "登录态失效或签名不匹配（%s），请更新 Cookie 里的 token/userid/mid/dfid" % code
        return False, msg or "领取失败（%s）" % (code or res.get("__error") or "无响应")

    def listen_song(self):
        res = self.call(
            "/youth/v2/report/listen_song",
            method="POST",
            params={"clientver": 10566},
            data={"mixsongid": LISTEN_SONG_ID},
            content_type="application/json; charset=utf-8",
        )
        code = self.code(res)
        if res.get("status") == 1 or code == "0":
            return True, res.get("msg") or "听歌 VIP 已领取"
        if code == "130012":
            return True, "听歌奖励今日已领取"
        if code in ("51002", "20018", "20017"):
            return False, "登录态失效（%s）" % code
        return False, res.get("error_msg") or res.get("msg") or "听歌奖励未领取（%s）" % (code or res.get("__error"))

    def vip_detail(self):
        res = self.call("/v1/get_union_vip", params={"busi_type": "concept"}, host=VIP_HOST)
        data = res.get("data") or {}
        for item in data.get("busi_vip") or []:
            if item.get("is_vip") and item.get("busi_type") == "concept":
                return item.get("vip_end_time", ""), item.get("remain_day")
        for item in data.get("busi_vip") or []:
            if item.get("is_vip"):
                return item.get("vip_end_time", ""), item.get("remain_day")
        return data.get("vip_end_time", ""), None


def main():
    cookie = os.environ.get("KUGOU_COOKIE", "").strip()
    if not cookie:
        log("缺少环境变量 KUGOU_COOKIE（需含 token / userid / mid / dfid）")
        return 1

    if os.environ.get("KUGOU_RANDOM_DELAY", "1") != "0":
        wait = random.randint(0, 3600)
        log("随机等待 %d 分 %d 秒后执行（00:00~01:00 内随机）" % (wait // 60, wait % 60))
        time.sleep(wait)

    client = Kugou(cookie)
    if not client.token or not client.userid:
        log("Cookie 缺少 token 或 userid，请重新抓取")
        return 1
    if client.dfid in ("", "-"):
        log("提示：Cookie 里没有 dfid，可能会报签名校验失败（20006）")

    ok = True

    good, msg = client.receive_day_vip()
    log("领取一天 VIP：", msg)
    ok = ok and good

    good, msg = client.listen_song()
    log("听歌领 VIP：", msg)
    ok = ok and good

    expire, remain = client.vip_detail()
    if expire:
        log("概念版会员到期：%s%s" % (expire, "" if remain is None else "（剩余 %s 天）" % remain))
    else:
        log("未查询到概念版会员信息（可能今天还没领到）")

    log("完成")
    # 青龙：返回非 0 会标记失败；已领取也算成功
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
