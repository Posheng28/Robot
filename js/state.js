// 全頁共用的狀態：機型只有一個，每一區都看這裡
export const state = {
  site: null,
  suppliers: null,
  routes: null,
  currentRobotId: "",
  currentRobotData: null,
  bom: [], // 整機零件表（號碼＝模型上的號碼球）
  explodeValue: 0, // 0~100 整機拆開，100~200 再拆到零件
  explodeTarget: null,
  iso: null, // 單獨拆開某個關節：{ assembly, value, target, rows }
  focusKey: null, // 零件表展開的那一列
  selectedObjectName: null, // 點到的那個構件
  highlightedPartId: null, // 亮起來的零件類別
};
