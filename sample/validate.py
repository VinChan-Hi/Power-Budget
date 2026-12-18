# -*- coding: utf-8 -*-
"""Validate Power Budget 0.6.4 sample .powerbudget.json files.

Usage:
    python validate.py            # checks all *.powerbudget.json next to this file
Exit code 0 = all checks passed.
"""
import json
import os
import re
import sys
from math import isclose

HERE = os.path.dirname(os.path.abspath(__file__))
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
CANVAS_W, CANVAS_H = 1920, 1244
ROLES = {"positive", "convert", "process", "ground", "negative"}
POWER_KEYS = {
    "outputConstant", "outputVoltage", "outputCurrent", "outputRipple", "outputEfficiency",
    "outputVoltageMax", "outputCurrentMax", "outputRippleMax", "outputEfficiencyMax",
    "ratedPower", "maxPower", "lossPower", "manualLossPowerMode",
    "conductionResistanceEnabled", "conductionResistanceOhms", "conductionResistanceMilliOhms",
    "processLoad", "processOutputEnabled", "processOutputPower", "filterRipple", "groundResistances",
}
NUMERIC_KEYS = {
    "outputVoltage", "outputCurrent", "outputRipple", "outputEfficiency",
    "outputVoltageMax", "outputCurrentMax", "outputRippleMax", "outputEfficiencyMax",
    "ratedPower", "maxPower", "processOutputPower", "filterRipple", "lossPower",
    "conductionResistanceOhms",
}
BOOL_KEYS = {
    "outputConstant", "processLoad", "processOutputEnabled",
    "conductionResistanceEnabled", "conductionResistanceMilliOhms", "manualLossPowerMode",
}

# Expected ground-container membership (ground node id -> member node ids) for each sample.
EXPECTED_GROUNDS = {
    "01-5V电机与单片机.powerbudget.json": {"gnd": ["ldo33", "mcu"], "pgnd": ["motor"]},
    "02-STM32-5V转3.3V.powerbudget.json": {},
    "03-2400W-ACDC电源树.powerbudget.json": {
        "chassis": ["emi", "tvs"],
        "gnd": ["rect", "llc"],
        "pgnd": ["out12", "outfilter"],
        "dgnd": ["flyback", "mcu"],
    },
    "04-PMIC多路供电.powerbudget.json": {},
    "05-小车电源树.powerbudget.json": {
        "node-1": ["node-8", "node-9"],
        "node-2": ["node-10"],
        "node-3": ["node-11", "node-12"],
        "node-4": ["node-13"],
    },
    "06-具身智能48V多路降压.powerbudget.json": {
        "pgnd": ["buck12", "arm", "joint"],
        "dgnd": ["conv4812", "ups", "filter12", "conv1233", "brain", "mcu"],
        "gnd": ["conv485", "camera", "lidar"],
    },
    "07-全3.3V模块供电.powerbudget.json": {
        "gnd": ["buck33", "filter1", "filter2", "mcu1", "wifi2", "oled3", "key4", "buzzer5", "gyro6", "led7", "uart8"],
    },
}
EXPECTED_NODE_COUNTS = {
    "01-5V电机与单片机.powerbudget.json": 7,
    "02-STM32-5V转3.3V.powerbudget.json": 4,
    "03-2400W-ACDC电源树.powerbudget.json": 14,
    "04-PMIC多路供电.powerbudget.json": 9,
    "05-小车电源树.powerbudget.json": 14,
    "06-具身智能48V多路降压.powerbudget.json": 18,
    "07-全3.3V模块供电.powerbudget.json": 14,
}


def num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def rect(node):
    return (node["x"], node["y"], node["x"] + node["width"], node["y"] + node["height"])


def overlap(a, b):
    """Positive-area overlap of two rects (x1,y1,x2,y2)."""
    return min(a[2], b[2]) - max(a[0], b[0]) > 0.5 and min(a[3], b[3]) - max(a[1], b[1]) > 0.5


def rect_contains(outer, inner, margin=10):
    return (inner[0] >= outer[0] + margin - 1e-6 and inner[1] >= outer[1] + margin - 1e-6
            and inner[2] <= outer[2] - margin + 1e-6 and inner[3] <= outer[3] - margin + 1e-6)


def on_15_grid(v):
    return abs(v / 15.0 - round(v / 15.0)) < 1e-9


def on_half_grid(v):
    return abs(v / 7.5 - round(v / 7.5)) < 1e-9


def segment_hits_rect(p, q, r, inset=0.5):
    """True if axis-aligned segment p-q enters the open rect r (inset by inset)."""
    x1, y1, x2, y2 = r[0] + inset, r[1] + inset, r[2] - inset, r[3] - inset
    if x2 <= x1 or y2 <= y1:
        return False
    sx1, sx2 = sorted((p[0], q[0]))
    sy1, sy2 = sorted((p[1], q[1]))
    if abs(sx1 - sx2) < 1e-6:  # vertical
        return x1 < sx1 < x2 and sy1 < y2 and sy2 > y1
    if abs(sy1 - sy2) < 1e-6:  # horizontal
        return y1 < sy1 < y2 and sx1 < x2 and sx2 > x1
    return False  # non-orthogonal segment: caller reports separately


def port_lead(point, axis, outward, dist=15.0):
    if axis == "horizontal":
        return (point[0] + outward * dist, point[1])
    return (point[0], point[1] + outward * dist)


def path_commands(start, lead, waypoints, end_lead, end, start_axis, end_axis):
    """Mirror iframe/editor.js connectionPathData(); returns canonical point list and 'd'."""
    pts = [start]
    if lead is not None:
        pts.append(lead)
    pts.extend(waypoints)
    if end_lead is not None:
        pts.append(end_lead)
    pts.append(end)

    def n(v):
        v = float(v)
        if abs(v - round(v)) < 1e-9:
            return str(int(round(v)))
        return ("%.6f" % v).rstrip("0").rstrip(".")

    d = ["M %s %s" % (n(start[0]), n(start[1]))]
    for i in range(1, len(pts)):
        prev, cur = pts[i - 1], pts[i]
        dx, dy = cur[0] - prev[0], cur[1] - prev[1]
        if lead is not None and i == 1:
            d.append(("V %s" if start_axis == "vertical" else "H %s") % (n(cur[1]) if start_axis == "vertical" else n(cur[0])))
        elif end_lead is not None and i == len(pts) - 1:
            d.append(("V %s" if end_axis == "vertical" else "H %s") % (n(cur[1]) if end_axis == "vertical" else n(cur[0])))
        elif abs(dx) < 1e-6:
            d.append("V %s" % n(cur[1]))
        elif abs(dy) < 1e-6:
            d.append("H %s" % n(cur[0]))
        elif abs(dx) >= abs(dy):
            d.append("V %s" % n(cur[1]))
            d.append("H %s" % n(cur[0]))
        else:
            d.append("H %s" % n(cur[0]))
            d.append("V %s" % n(cur[1]))
    return " ".join(d), pts


TOKEN_RE = re.compile(r"[MHVZz]|-?\d+(?:\.\d+)?")


def parse_path_d(d):
    """Parse an absolute M/H/V path (the subset produced by the editor) into a polyline."""
    tokens = TOKEN_RE.findall(str(d or ""))
    pts = []
    cur = None
    i = 0
    cmd = None
    while i < len(tokens):
        token = tokens[i]
        if token.isalpha():
            cmd = token
            i += 1
            if cmd in "Zz":
                continue
            if cmd == "M":
                if i + 1 >= len(tokens):
                    raise ValueError("M needs two values")
                cur = (float(tokens[i]), float(tokens[i + 1]))
                pts.append(cur)
                i += 2
                cmd = "L"
                continue
        if cmd in ("H", "h"):
            if i >= len(tokens):
                raise ValueError("H needs a value")
            x = float(tokens[i])
            cur = (x, cur[1])
            pts.append(cur)
            i += 1
        elif cmd in ("V", "v"):
            if i >= len(tokens):
                raise ValueError("V needs a value")
            y = float(tokens[i])
            cur = (cur[0], y)
            pts.append(cur)
            i += 1
        elif cmd in ("L", "l"):
            if i + 1 >= len(tokens):
                raise ValueError("L needs two values")
            cur = (float(tokens[i]), float(tokens[i + 1]))
            pts.append(cur)
            i += 2
        else:
            raise ValueError("unsupported path command: %r" % (cmd,))
    if not pts:
        raise ValueError("empty path")
    return pts


def validate_file(path):
    errors = []
    notes = []

    def err(msg):
        errors.append(msg)

    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as exc:  # noqa: BLE001
        return [f"JSON 解析失败: {exc}"], [], []

    name = os.path.basename(path)
    if raw.get("format") != "power-budget-flow":
        err("format 必须是 power-budget-flow")
    if raw.get("version") != 2:
        err("version 必须是 2")
    doc = raw.get("document") or {}
    vb = doc.get("viewBox") or {}
    if not (num(vb.get("x")) and num(vb.get("y")) and num(vb.get("width")) and num(vb.get("height"))):
        err("document.viewBox 不完整")
    elif (vb["x"], vb["y"], vb["width"], vb["height"]) != (0, 0, CANVAS_W, CANVAS_H):
        err("document.viewBox 应为 0 0 1920 1244")
    if "boardBinding" in doc:
        err("document 不应包含 boardBinding")
    if "boardBinding" in raw:
        err("顶级不应包含 boardBinding")
    for bad in ("projectId",):
        if isinstance(raw.get("project"), dict) and "5207232b" in str(raw["project"].get(bad, "")):
            err("project 仍包含真实工程 ID")
    if not doc.get("title"):
        err("document.title 为空")

    graph = raw.get("graph") or {}
    nodes = graph.get("nodes")
    edges = graph.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list):
        return ["graph.nodes / graph.edges 缺失"], [], []
    nodes_by_id = {}
    for i, n in enumerate(nodes):
        nid = n.get("id")
        if not isinstance(nid, str) or not nid:
            err(f"nodes[{i}] 缺少 id")
            continue
        if nid in nodes_by_id:
            err(f"节点 id 重复: {nid}")
        nodes_by_id[nid] = n
        if n.get("role") not in ROLES:
            err(f"{nid}: role 非法: {n.get('role')!r}")
        if not n.get("title"):
            err(f"{nid}: title 为空")
        for k in ("x", "y", "width", "height"):
            if not num(n.get(k)):
                err(f"{nid}: {k} 非数字")
        if not all(num(n.get(k)) for k in ("x", "y", "width", "height")):
            continue
        x, y, w, h = n["x"], n["y"], n["width"], n["height"]
        if w <= 0 or h <= 0:
            err(f"{nid}: 宽高必须为正")
        if x < 0 or y < 0 or x + w > CANVAS_W or y + h > CANVAS_H:
            err(f"{nid}: 超出画布 ({x},{y},{w},{h})")
        if not all(on_15_grid(v) for v in (x, y)):
            err(f"{nid}: 节点坐标未落在 15px 栅格: ({x},{y})")
        if not all(on_15_grid(v) for v in (w, h)):
            err(f"{nid}: 宽高未落在 15px 栅格: ({w},{h})")
        if "boardBinding" in n:
            err(f"{nid}: 不应包含 boardBinding")
        if "binding" in n:
            err(f"{nid}: 不应包含 binding")
        if "svg" in n:
            err(f"{nid}: 不应包含 svg")
        power = n.get("power")
        if power is not None:
            if not isinstance(power, dict):
                err(f"{nid}: power 必须是对象")
            else:
                for k, v in power.items():
                    if k not in POWER_KEYS:
                        err(f"{nid}: power 含未知字段 {k}")
                    elif k in NUMERIC_KEYS and not (num(v) and v >= 0 and v == v and v not in (float("inf"), float("-inf"))):
                        err(f"{nid}: power.{k} 必须是非负有限数")
                    elif k in BOOL_KEYS and not isinstance(v, bool):
                        err(f"{nid}: power.{k} 必须是布尔值")
                if power.get("outputVoltage") is not None and n.get("role") == "process":
                    err(f"{nid}: 处理节点不改变电压，不应设置 outputVoltage")
                if power.get("processOutputEnabled") and not power.get("processLoad"):
                    err(f"{nid}: 滤波模式不应启用 processOutputEnabled")
                if power.get("processOutputEnabled") and not (power.get("processOutputPower") or 0) > 0:
                    err(f"{nid}: 启用 processOutputEnabled 时 processOutputPower 应 > 0")

    if name in EXPECTED_NODE_COUNTS and len(nodes) != EXPECTED_NODE_COUNTS[name]:
        err(f"节点数 {len(nodes)} 与预期 {EXPECTED_NODE_COUNTS[name]} 不符")

    if len([n for n in nodes if n.get("role") == "positive"]) < 1:
        err("缺少 positive 正极节点")
    if len([n for n in nodes if n.get("role") == "negative"]) < 1:
        err("缺少 negative 负极节点")

    # ---- edges ----
    edge_ids = set()
    pair_seen = set()
    edge_polylines = []
    for i, e in enumerate(edges):
        eid = e.get("id")
        if not isinstance(eid, str) or not eid:
            err(f"edges[{i}] 缺少 id")
        elif eid in edge_ids:
            err(f"连线 id 重复: {eid}")
        edge_ids.add(eid)
        f, t = e.get("from"), e.get("to")
        if f not in nodes_by_id:
            err(f"{eid}: from 引用不存在节点 {f}")
            continue
        if t not in nodes_by_id:
            err(f"{eid}: to 引用不存在节点 {t}")
            continue
        if f == t:
            err(f"{eid}: 自环连线")
        fn, tn = nodes_by_id[f], nodes_by_id[t]
        allowed_ground_return = (fn.get("role") == "ground" and tn.get("role") == "negative"
                                 and e.get("layer") == "power")
        if fn.get("role") == "ground" or tn.get("role") == "ground":
            if not allowed_ground_return:
                err(f"{eid}: 地网络容器只允许作为 ground → negative 的 power 回流汇总线起点 ({f} → {t})")
        layer = e.get("layer")
        if layer not in ("power", "signal"):
            err(f"{eid}: layer 非法: {layer!r}")
        direction = e.get("direction")
        if layer == "power" and direction != "one-way":
            err(f"{eid}: power 层必须是 one-way，实际 {direction!r}")
        # 信号层单/双向只是弱语义约定（双向=互相通信，单向=单向通信/采集/控制），
        # 这里只校验 direction 的取值合法，不强制与 protocol/control/acquisition 匹配。
        if layer == "signal" and direction not in ("one-way", "two-way"):
            err(f"{eid}: signal 层 direction 非法: {direction!r}")
        key = (layer, f, t)
        if key in pair_seen:
            err(f"{eid}: 重复连线 {layer} {f}→{t}")
        pair_seen.add(key)
        if layer == "power" and e.get("signal") is not None:
            err(f"{eid}: power 连线不应带 signal 属性")
        if layer == "signal":
            sig = e.get("signal")
            if sig is not None and not isinstance(sig, dict):
                err(f"{eid}: signal 必须是对象")
            elif isinstance(sig, dict):
                for k in sig:
                    if k not in ("protocol", "protocolCustom", "control", "controlCustom", "acquisition",
                                 "acquisitionCustom", "level"):
                        err(f"{eid}: signal 含未知字段 {k}")
                if sig.get("protocol") not in (None, "i2c", "spi", "uart", "can", "usb", "other"):
                    err(f"{eid}: signal.protocol 非法: {sig.get('protocol')!r}")
                if sig.get("control") not in (None, "pwm", "io", "other"):
                    err(f"{eid}: signal.control 非法: {sig.get('control')!r}")
                if sig.get("acquisition") not in (None, "adc", "dac", "pwm-capture", "io-input", "other"):
                    err(f"{eid}: signal.acquisition 非法: {sig.get('acquisition')!r}")
                if sig.get("level") is not None and not (num(sig["level"]) and sig["level"] >= 0):
                    err(f"{eid}: signal.level 必须是非负数")

        # ---- geometry (required in the samples) ----
        geo = e.get("geometry")
        if not isinstance(geo, dict):
            err(f"{eid}: 缺少 geometry")
            continue
        for k in ("d", "from", "to", "fromLocal", "toLocal", "fromAxis", "toAxis", "fromOutward", "toOutward", "waypoints"):
            if k not in geo:
                err(f"{eid}: geometry 缺少 {k}")
        if any(k not in geo for k in ("from", "to", "fromLocal", "toLocal")):
            continue
        try:
            start = (float(geo["from"]["x"]), float(geo["from"]["y"]))
            end = (float(geo["to"]["x"]), float(geo["to"]["y"]))
            fl = (float(geo["fromLocal"]["x"]), float(geo["fromLocal"]["y"]))
            tl = (float(geo["toLocal"]["x"]), float(geo["toLocal"]["y"]))
            wps = [(float(p["x"]), float(p["y"])) for p in geo.get("waypoints") or []]
        except Exception as exc:  # noqa: BLE001
            err(f"{eid}: geometry 坐标无法解析: {exc}")
            continue
        if not isclose(fl[0] + fn["x"], start[0], abs_tol=1e-6) or not isclose(fl[1] + fn["y"], start[1], abs_tol=1e-6):
            err(f"{eid}: geometry.fromLocal 与 from 世界坐标不一致")
        if not isclose(tl[0] + tn["x"], end[0], abs_tol=1e-6) or not isclose(tl[1] + tn["y"], end[1], abs_tol=1e-6):
            err(f"{eid}: geometry.toLocal 与 to 世界坐标不一致")
        fa, ta = geo.get("fromAxis"), geo.get("toAxis")
        fo, too = geo.get("fromOutward"), geo.get("toOutward")
        if fa not in ("horizontal", "vertical") or ta not in ("horizontal", "vertical"):
            err(f"{eid}: fromAxis/toAxis 非法")
            continue
        if fo not in (-1, 1) or too not in (-1, 1):
            err(f"{eid}: fromOutward/toOutward 必须是 ±1")
            continue

        legacy = (name == "05-小车电源树.powerbudget.json")
        tol = 1.5 if legacy else 0.01
        enforce_grid = not legacy

        def check_anchor(node, local, axis, outward, label):
            w, h = node["width"], node["height"]
            lx, ly = local
            ok = False
            if axis == "vertical":
                if not -tol <= lx <= w + tol:
                    err(f"{eid}: {label} 锚点超出节点水平边范围: local={local}")
                    return
                if enforce_grid and not on_half_grid(lx):
                    err(f"{eid}: {label} 锚点不在 7.5px 半格: {lx}")
                if outward == -1:
                    ok = isclose(ly, 0, abs_tol=tol)
                else:
                    ok = isclose(ly, h, abs_tol=tol)
            else:
                if not -tol <= ly <= h + tol:
                    err(f"{eid}: {label} 锚点超出节点竖直边范围: local={local}")
                    return
                if enforce_grid and not on_half_grid(ly):
                    err(f"{eid}: {label} 锚点不在 7.5px 半格: {ly}")
                if outward == -1:
                    ok = isclose(lx, 0, abs_tol=tol)
                else:
                    ok = isclose(lx, w, abs_tol=tol)
            if not ok:
                err(f"{eid}: {label} 锚点方向与 outward/axis 不一致: local={local}, axis={axis}, outward={outward}")

        check_anchor(fn, fl, fa, fo, "from")
        check_anchor(tn, tl, ta, too, "to")
        if enforce_grid and (not on_half_grid(start[0]) or not on_half_grid(start[1])):
            err(f"{eid}: from 世界坐标不在 7.5px 半格: {start}")
        if enforce_grid and (not on_half_grid(end[0]) or not on_half_grid(end[1])):
            err(f"{eid}: to 世界坐标不在 7.5px 半格: {end}")
        if not (0 <= start[0] <= CANVAS_W and 0 <= start[1] <= CANVAS_H):
            err(f"{eid}: from 超出画布: {start}")
        if not (0 <= end[0] <= CANVAS_W and 0 <= end[1] <= CANVAS_H):
            err(f"{eid}: to 超出画布: {end}")
        for wp in wps:
            if enforce_grid and not (on_half_grid(wp[0]) and on_half_grid(wp[1])):
                err(f"{eid}: waypoint 不在 7.5px 半格: {wp}")
            if not (0 <= wp[0] <= CANVAS_W and 0 <= wp[1] <= CANVAS_H):
                err(f"{eid}: waypoint 超出画布: {wp}")

        f_lead = port_lead(start, fa, fo)
        t_lead = port_lead(end, ta, too)
        expected_d, _ = path_commands(start, f_lead, wps, t_lead, end, fa, ta)
        try:
            got_pts = parse_path_d(geo.get("d", ""))
            exp_pts = parse_path_d(expected_d)
        except Exception as exc:  # noqa: BLE001
            err(f"{eid}: geometry.d 无法解析: {exc}")
            continue
        if len(got_pts) != len(exp_pts) or any(
            abs(a[0] - b[0]) > 0.02 or abs(a[1] - b[1]) > 0.02 for a, b in zip(got_pts, exp_pts)
        ):
            err(f"{eid}: geometry.d 与端点/折点重算结果不一致\n    got: {geo.get('d')}\n    exp: {expected_d}")
        edge_polylines.append((eid, got_pts))
        # 首尾 15px 端口引出段允许贴着本节点边缘；中间折线路段必须正交且不得穿过任何普通节点。
        for idx in range(1, len(got_pts) - 2):
            a, b = got_pts[idx], got_pts[idx + 1]
            if abs(a[0] - b[0]) > 0.5 and abs(a[1] - b[1]) > 0.5:
                err(f"{eid}: 中段非正交 {a}→{b}")
            for nid, node in nodes_by_id.items():
                if node.get("role") == "ground":
                    continue
                if segment_hits_rect(a, b, rect(node), inset=0.5):
                    err(f"{eid}: 连线中段穿过节点 {nid} ({a}→{b})")
        for a, b in zip(got_pts, got_pts[1:]):
            if abs(a[0] - b[0]) > 0.5 and abs(a[1] - b[1]) > 0.5:
                err(f"{eid}: 路径段非正交 {a}→{b}")
            if not (0 <= a[0] <= CANVAS_W and 0 <= a[1] <= CANVAS_H and 0 <= b[0] <= CANVAS_W and 0 <= b[1] <= CANVAS_H):
                err(f"{eid}: 路径点超出画布 {a}→{b}")

    # ---- graph semantics ----
    power_out = {nid: [] for nid in nodes_by_id}
    power_in = {nid: [] for nid in nodes_by_id}
    for e in edges:
        if e.get("layer") == "power" and e.get("from") in nodes_by_id and e.get("to") in nodes_by_id:
            power_out[e["from"]].append(e["to"])
            power_in[e["to"]].append(e["from"])
    returning_grounds = set()
    for nid, n in nodes_by_id.items():
        if n.get("role") == "ground":
            if power_in[nid]:
                err(f"{nid}: 地网络容器不应有 power 输入")
            for target in power_out[nid]:
                if nodes_by_id.get(target, {}).get("role") == "negative":
                    returning_grounds.add(nid)
                else:
                    err(f"{nid}: 地网络容器只能用 power 单向线接到 negative（{nid} → {target}）")

    def inside_returning_ground(nid):
        source_rect = rect(nodes_by_id[nid])
        return any(overlap(rect(nodes_by_id[gid]), source_rect) for gid in returning_grounds)

    for nid, n in nodes_by_id.items():
        role = n.get("role")
        spec = n.get("power") or {}
        if role == "ground":
            continue
        if role == "positive":
            if not power_out[nid]:
                err(f"{nid}: 正极没有 power 输出")
            if power_in[nid]:
                err(f"{nid}: 正极不应有 power 输入")
        if role == "negative":
            if not power_in[nid]:
                err(f"{nid}: 负极没有 power 输入")
            if power_out[nid]:
                err(f"{nid}: 负极不应有 power 输出")
        if role == "process":
            load = spec.get("processLoad", True)
            output_enabled = bool(spec.get("processOutputEnabled", False))
            if load and not output_enabled:
                if not power_out[nid] and not inside_returning_ground(nid):
                    err(f"{nid}: 负载节点没有汇入负极回流（应直接连 negative，或位于已接 negative 的地容器内）")
                for target in power_out[nid]:
                    if nodes_by_id[target].get("role") != "negative":
                        err(f"{nid}: 纯负载节点只能连向 negative（{nid} → {target}）")
            if load and output_enabled:
                if not spec.get("processOutputPower", 0) > 0:
                    err(f"{nid}: 负载兼输出（PMIC）模式应填写 processOutputPower > 0")
                if not any(nodes_by_id[t].get("role") != "negative" for t in power_out[nid]):
                    err(f"{nid}: 负载兼输出模式应向后级供电")
            if not load:
                if output_enabled:
                    err(f"{nid}: 滤波模式不应启用 processOutputEnabled")
                if not power_in[nid] or not power_out[nid]:
                    err(f"{nid}: 滤波（pass-through）节点应有 power 输入与输出")
        if role == "convert":
            if not power_in[nid]:
                err(f"{nid}: 变换节点没有 power 输入")
            if not power_out[nid]:
                err(f"{nid}: 变换节点没有 power 输出")
    # power layer cycle check
    state = {}

    def dfs(u):
        state[u] = 1
        for v in power_out[u]:
            if state.get(v) == 1:
                return True
            if state.get(v) is None and dfs(v):
                return True
        state[u] = 2
        return False

    for nid in nodes_by_id:
        if state.get(nid) is None and dfs(nid):
            err("power 图层存在回路")
            break

    # ---- ground containers: containment, membership, no overlap with unrelated nodes ----
    grounds = [n for n in nodes if n.get("role") == "ground"]
    expected = EXPECTED_GROUNDS.get(name)
    if expected is not None:
        got_ids = {g["id"] for g in grounds}
        if got_ids != set(expected):
            err(f"地网络容器集合不符: got {sorted(got_ids)}, expected {sorted(expected)}")
        for g in grounds:
            want = set(expected.get(g["id"], []))
            gr = rect(g)
            actual = set()
            for nid, n in nodes_by_id.items():
                if n.get("role") == "ground":
                    continue
                if overlap(gr, rect(n)):
                    actual.add(nid)
            if actual != want:
                err(f"地容器 {g['id']} 的成员不符: got {sorted(actual)}, expected {sorted(want)}")
            for nid in want:
                if nid in nodes_by_id and not rect_contains(gr, rect(nodes_by_id[nid]), margin=10):
                    err(f"地容器 {g['id']} 未完整包住 {nid}（需 ≥10px 内边距）")
    for i, a in enumerate(grounds):
        for b in grounds[i + 1:]:
            if overlap(rect(a), rect(b)):
                err(f"地容器重叠: {a['id']} ↔ {b['id']}")
        for nid, n in nodes_by_id.items():
            if n.get("role") == "ground" or n is a:
                continue
            if overlap(rect(a), rect(n)):
                # membership already checked when expected is known
                if expected is None or nid not in expected.get(a["id"], []):
                    err(f"地容器 {a['id']} 覆盖了非预期节点 {nid}")
    # normal node overlap check
    normal = [n for n in nodes if n.get("role") != "ground"]
    for i, a in enumerate(normal):
        for b in normal[i + 1:]:
            if overlap(rect(a), rect(b)):
                err(f"普通节点重叠: {a['id']} ↔ {b['id']}")

    # ---- info: wire crossings & node/crossing count ----
    crossings = []
    for i in range(len(edge_polylines)):
        eid1, p1 = edge_polylines[i]
        for j in range(i + 1, len(edge_polylines)):
            eid2, p2 = edge_polylines[j]
            for a, b in zip(p1, p1[1:]):
                for c, d in zip(p2, p2[1:]):
                    hit = segment_intersection(a, b, c, d)
                    if hit:
                        crossings.append((eid1, eid2, hit))

    notes.append(f"nodes={len(nodes)} edges={len(edges)} "
                 f"(power={sum(1 for e in edges if e.get('layer') == 'power')}, "
                 f"signal={sum(1 for e in edges if e.get('layer') == 'signal')}) "
                 f"grounds={len(grounds)} wire-crossings={len(crossings)}")
    for c in crossings:
        notes.append(f"  crossing: {c[0]} × {c[1]} @ ({c[2][0]:g}, {c[2][1]:g})")
    return errors, notes, crossings


def segment_intersection(a, b, c, d):
    """Return an interior crossing point of two orthogonal segments, ignoring shared endpoints/collinear overlap."""
    def ori(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    r1, r2 = ori(a, b, c), ori(a, b, d)
    r3, r4 = ori(c, d, a), ori(c, d, b)
    if ((r1 > 0 and r2 < 0) or (r1 < 0 and r2 > 0)) and ((r3 > 0 and r4 < 0) or (r3 < 0 and r4 > 0)):
        # perpendicular interior intersection
        ax1, ax2 = sorted((a[0], b[0]))
        ay1, ay2 = sorted((a[1], b[1]))
        cx1, cx2 = sorted((c[0], d[0]))
        cy1, cy2 = sorted((c[1], d[1]))
        x = ax1 if abs(ax1 - ax2) < 1e-6 else cx1
        y = ay1 if abs(ay1 - ay2) < 1e-6 else cy1
        return (x, y)
    return None


def main():
    files = sorted(f for f in os.listdir(HERE) if f.endswith(".powerbudget.json"))
    if not files:
        print("no .powerbudget.json files found")
        return 1
    if len(files) < 5:
        print(f"WARNING: only {len(files)} sample files found (expected 5-6)")
    all_ok = True
    total_errors = 0
    for fn in files:
        errors, notes, _ = validate_file(os.path.join(HERE, fn))
        print("=" * 78)
        print(fn)
        for note in notes:
            print("  · " + note)
        if errors:
            all_ok = False
            total_errors += len(errors)
            for e in errors:
                print("  [FAIL] " + e)
        else:
            print("  [PASS] JSON/format, unique ids, endpoints, power direction, ground return rule,")
            print("         container membership & non-overlap, canvas/grid, geometry & route clearance")
    print("=" * 78)
    expected_files = set(EXPECTED_NODE_COUNTS)
    missing = expected_files - set(files)
    if missing:
        all_ok = False
        print("MISSING files:", sorted(missing))
    if all_ok:
        print(f"RESULT: PASS — {len(files)} files, 0 errors")
        return 0
    print(f"RESULT: FAIL — {total_errors} errors")
    return 1


if __name__ == "__main__":
    sys.exit(main())
