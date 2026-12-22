// 零件表：把模型裡一堆 assembly 併成十來列，左右、前後對稱的算同一列
import { filled, stripParen, zhOnly } from "./text.js";

const SIDE_ZH = { left: "左", right: "右", FL: "左前", FR: "右前", RL: "左後", RR: "右後", BL: "左後", BR: "右後", L: "左", R: "右", front: "前", rear: "後" };

// 把 assembly 名拆成「哪一種」和「哪一邊」
function splitSide(asm) {
  let m;
  if ((m = asm.match(/^(left|right)_(.*)$/))) return { base: `*_${m[2]}`, side: SIDE_ZH[m[1]] };
  if ((m = asm.match(/^leg_(FL|FR|RL|RR)\/(.*)$/))) return { base: `leg_*/${m[2]}`, side: SIDE_ZH[m[1]] };
  if ((m = asm.match(/^((?:mobility|perception)\/.*)_(FL|FR|BL|BR|L|R|front|rear)$/))) return { base: `${m[1]}_*`, side: SIDE_ZH[m[2]] };
  return { base: asm, side: "" };
}

// 每列：[名稱, 哪些 assembly, 號碼球指哪一種（不寫就指第一種）]；由上往下排
const GROUPS = {
  humanoid: [
    ["頭", /^head\/(camera|shell)/, /shell/],
    ["頸", /^head\/neck/],
    ["肩", /arm\/shoulder/],
    ["肘", /arm\/elbow/],
    ["腕", /arm\/wrist/],
    ["手", /_hand$/],
    ["運算、通訊與 IMU", /^torso\/(compute|comm|imu)/],
    ["電池包", /^torso\/battery/],
    ["腰", /^pelvis\/waist/],
    ["髖", /leg\/hip/],
    ["膝", /leg\/knee/],
    ["踝與腳掌", /leg\/(ankle|foot)/],
    ["骨架、外殼與線束", /./, /^torso\/cover/],
  ],
  quadruped: [
    ["光達", /^head\/lidar/],
    ["相機與感測頭", /^head\//, /shell/],
    ["運算、控制、通訊與 IMU", /^body\/(compute|controller|comm|imu)/],
    ["電池包", /^body\/battery/],
    ["髖側擺關節", /hip_abduct/],
    ["髖俯仰關節", /hip_(pitch|bracket)/, /hip_pitch/],
    ["膝馬達", /knee_motor/],
    ["膝連桿與小腿", /knee_link/],
    ["機身骨架、外殼與線束", /./, /body\/payload/],
  ],
  industrial6: [
    ["T 軸（J6 法蘭）", /T_axis/],
    ["B 軸（J5 手腕俯仰）", /B_axis/],
    ["R 軸（J4 前臂自轉）", /R_axis/],
    ["手腕三顆馬達", /_motor$/],
    ["手腕傳動軸", /upper_arm\/shafts/],
    ["U 軸（J3 肘）", /U_axis/],
    ["L 軸（J2 肩）", /L_axis/],
    ["S 軸（J1 底座）", /S_axis/],
    ["本體鑄件", /casting/, /lower_arm/],
    ["底座接線與備援電池", /^base\/(battery|panel)/],
    ["本體線束與管線", /^dress_pack/],
    ["控制櫃", /^cabinet/, /cabinet\/amp/],
  ],
  scara: [
    ["第二臂", /^arm2$/],
    ["Y 軸（J2 肘）", /j2_y/],
    ["Z／R 軸柱", /zr_axis/],
    ["第一臂", /^arm1$/],
    ["X 軸（J1 肩）", /j1_x/],
    ["線束與氣管", /umbilical/],
    ["底座", /^base$/],
    ["控制器", /^controller$/],
  ],
  cobot: [
    ["J6 工具端", /^J6$/],
    ["J5 手腕", /^J5$/],
    ["J4 手腕", /^J4$/],
    ["末端法蘭", /^tool$/],
    ["J3 肘", /^J3$/],
    ["J2 肩", /^J2$/],
    ["J1 底座旋轉", /^J1$/],
    ["臂管與轉接座", /arm|adapter|wrist/, /^forearm/],
    ["底座", /^base/],
    ["控制盒與示教器", /^control_box/],
  ],
  wheeled: [
    ["光達", /lidar/],
    ["深度相機", /camera/],
    ["運算、控制與通訊", /^compute_bay/],
    ["電池包", /power_bay\/battery/],
    ["電池管理板", /power_bay\/bms/],
    ["驅動輪", /drive_/],
    ["萬向腳輪", /caster_/],
    ["底盤骨架與上蓋", /^chassis/],
  ],
};

export function moduleInfo(robotData, assembly) {
  const objs = robotData.objects.filter((o) => o.assembly === assembly);
  const zh = objs.find((o) => zhOnly(o.module_zh))?.module_zh;
  const specObj = objs.find((o) => o.spec_idx >= 0);
  const { base, side } = splitSide(assembly);
  // 整艙共用一個名字的（電源艙、運算艙），改用零件自己的名字
  const own = zh && !/艙$|^底盤$/.test(zh) ? zh : objs[0]?.label_zh || zh || "";
  const raw = own.replace(/^(J\d[^／]*)／.*$/, "$1"); // 協作機器人的關節名後面黏著第一個零件
  const plain = side ? raw.replace(/^(左前|右前|左後|右後|左|右)(?=.)/, "").replace(/(.)(左前|右前|左後|右後|左|右|前|後)$/, "$1") : raw;
  return {
    assembly, base, side, objs,
    name: plain, // 不分左右
    fullName: side ? `${side}${plain}` : raw,
    spec: specObj ? robotData.specs[specObj.spec_idx] : null,
    region: objs.find((o) => o.region_zh)?.region_zh || "其他",
  };
}

export function specBrief(sp) {
  if (!sp) return "";
  return [sp.motor_type, sp.transmission].filter((v) => filled(v) && !/^未公開/.test(v)).join("＋");
}

// 清單上只留短的：括號說明拿掉，有「估、可能」的留著；全文在點開後的卡片裡
const HEDGE = /估|可能|推定/;
const shortBrief = (sp) => {
  const s = specBrief(sp);
  if ((s.match(/（/g) || []).length !== (s.match(/）/g) || []).length) return s;
  const cut = s.replace(/（([^（）]*)）/g, (all, x) => (HEDGE.test(x) ? all : ""));
  return cut.replace(/（[^（）]*推定[^（）]*）(?=（可能）)/g, "");
};

function qtyText(mods, robotId) {
  const sides = Math.max(...mods.map((m) => m.sides.length));
  if (sides === 1) return mods.length > 1 ? `${mods.length} 個` : "1 個";
  if (mods.some((m) => m.sides.length !== sides)) return `${mods.reduce((a, m) => a + m.sides.length, 0)} 件`;
  const word = sides === 4 ? (robotId === "quadruped" ? "四腿各" : "四角各") : mods[0].sides[0].side === "前" ? "前後各" : "左右各";
  return `${word} ${mods.length}`;
}

export function buildBom(robotData) {
  const defs = GROUPS[robotData.id] || [];
  const rows = defs.map(([name, , rep]) => ({ name, rep, mods: new Map() }));
  const rest = { name: "其他", mods: new Map() };
  for (const asm of new Set(robotData.objects.map((o) => o.assembly))) {
    const i = defs.findIndex(([, re]) => re.test(asm));
    const row = i >= 0 ? rows[i] : rest;
    const info = moduleInfo(robotData, asm);
    if (!row.mods.has(info.base)) row.mods.set(info.base, { base: info.base, name: info.name, sides: [] });
    row.mods.get(info.base).sides.push(info);
  }
  return [...rows, rest].filter((r) => r.mods.size).map((r, i) => {
    const modules = [...r.mods.values()];
    const briefs = [...new Set(modules.map((m) => shortBrief(m.sides[0].spec)).filter(Boolean))];
    const names = modules.length > 1 ? modules.map((m) => stripParen(m.name)) : [...new Set(modules[0].sides[0].objs.map((o) => stripParen(o.label_zh)))];
    const list = [...new Set(names)];
    return {
      key: `g${i + 1}`, no: i + 1, name: r.name, modules,
      rep: modules.find((m) => m.sides.some((s) => r.rep?.test(s.assembly))) || modules[0],
      asms: new Set(modules.flatMap((m) => m.sides.map((s) => s.assembly))),
      qty: qtyText(modules, robotData.id),
      brief: briefs.length === 1 || briefs.length === 2 ? briefs.join("；") : `${list.slice(0, 4).join("、")}${list.length > 4 ? "等" : ""}`,
    };
  });
}

// 零件的短名：「諧波：剛輪」→「剛輪」、「J1 底座旋轉／驅動板」→「驅動板」
export const pieceName = (o) => String(o.label_zh || o.part_zh || "").replace(/^J\d[^／]*／/, "").replace(/^[^：（]{1,6}：/, "");
const fullPiece = (o) => String(o.label_zh || o.part_zh || "").replace(/^J\d[^／]*／/, "");

// 一個關節拆開後的零件表：同一類零件併一列，照拆開的方向排號碼
export function buildJointRows(objs, partZh) {
  const axis = [0, 1, 2].map((i) => Math.max(...objs.map((o) => o.explode_l2[i])) - Math.min(...objs.map((o) => o.explode_l2[i])));
  const ax = axis.indexOf(Math.max(...axis));
  const at = (o) => o.explode_l2[ax];
  const byPart = new Map();
  objs.forEach((o) => byPart.set(o.part_id, [...(byPart.get(o.part_id) || []), o]));
  const split = byPart.size <= 3; // 種類太少就一件一列
  const rows = split
    ? objs.map((o) => ({ part_id: o.part_id, objs: [o], name: fullPiece(o) }))
    : [...byPart].map(([pid, list]) => ({ part_id: pid, objs: list, name: partZh(pid) || fullPiece(list[0]) }));
  const mid = (r) => r.objs.reduce((a, o) => a + at(o), 0) / r.objs.length;
  if (axis[ax] > 0) rows.sort((a, b) => (a.part_id === "structure_frame") - (b.part_id === "structure_frame") || mid(b) - mid(a));
  return rows.map((r, i) => ({ ...r, key: `p${i + 1}`, no: i + 1, split }));
}
