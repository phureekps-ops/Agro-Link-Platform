/**
 * ตัวคำนวณแผนจัดซื้อผู้ขายหลายราย หลายคลัง (ระยะ 3 — grant_group_buy_multi_seller.sql)
 * ฟังก์ชันล้วน ไม่แตะฐานข้อมูล — ย้ายไปเป็น service Python ภายหลังได้โดยใช้ input/output เดิม
 *
 * ข้อตัดสินใจ (5 ธ.ค. 2569):
 *  - แบ่งปริมาณของผู้ซื้อให้หลายผู้ขายได้ แต่ให้น้อยที่สุด: ปกติแต่ละปลายทางได้จากข้อเสนอ (ผู้ขาย × คลัง) เดียวเต็มปริมาณ
 *    แบ่งเฉพาะเมื่อกำลังจัดส่งไม่พอ (fallback) และแบ่งให้น้อยชิ้นที่สุด
 *  - ผู้ซื้อจ่ายตามราคาของผู้ขายของตน (ไม่มีกองกลาง) — แผนแสดงราคาเฉลี่ยเพื่อความโปร่งใส
 *
 * เป้าหมาย: ต้นทุนรวมถึงปลายทางต่ำสุด (Σ ปริมาณ × ราคาส่งถึงต่อหน่วย) ภายใต้กำลังจัดส่งของแต่ละคลัง
 * และปริมาณขั้นต่ำของคลัง (ได้รับจัดสรรน้อยกว่าขั้นต่ำ → ตัดคลังนั้นออกแล้วคำนวณใหม่)
 * วิธี: Branch & Bound (จำกัดจำนวนโหนด) เริ่มจากคำตอบแบบ regret-greedy · เกินขีดจำกัด = ใช้คำตอบดีที่สุดที่พบ
 *
 * input  destinations: [{ id, qty }]
 *        offers: [{ id, sellerId, capacity, minQty?, cost: { [destId]: unitCost } }]
 * output { assignments: [{ destId, offerId, sellerId, qty, unitCost, amount, split }], shortfall: [{ destId, qty }],
 *          totalCost, totalQty, excludedOffers: [{ offerId, reason }], method, nodes }
 */
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const EPS = 1e-9;
const NODE_LIMIT = 250000;

function solveWhole(dests, offers) {
  // ค่าปรับต่อหน่วยของปลายทางที่ไม่ได้จัดสรรเต็ม (ให้สำคัญกว่าเรื่องราคาเสมอ)
  const maxCost = Math.max(1, ...offers.flatMap((o) => Object.values(o.cost)));
  const PENALTY = maxCost * 1000;
  // ตัวเลือกของแต่ละปลายทาง: ข้อเสนอที่มีราคาและกำลังพอทั้งปลายทาง เรียงจากถูกไปแพง
  const cands = dests.map((d) => offers
    .filter((o) => o.cost[d.id] !== undefined && o.capacity + EPS >= d.qty)
    .map((o) => ({ o, c: o.cost[d.id] * d.qty }))
    .sort((a, b) => a.c - b.c));
  const lower = dests.map((d, i) => (cands[i].length ? cands[i][0].c : PENALTY * d.qty));

  // regret-greedy เป็นคำตอบตั้งต้น
  const cap = new Map(offers.map((o) => [o.id, o.capacity]));
  const greedy = new Array(dests.length).fill(null);
  const left = new Set(dests.map((_, i) => i));
  while (left.size) {
    let pick = -1;
    let pickRegret = -1;
    let pickOffer = null;
    for (const i of left) {
      const feas = cands[i].filter((x) => cap.get(x.o.id) + EPS >= dests[i].qty);
      const regret = feas.length === 0 ? Infinity : (feas.length === 1 ? PENALTY * dests[i].qty - feas[0].c : feas[1].c - feas[0].c);
      if (regret > pickRegret || (regret === pickRegret && dests[i].qty > dests[pick].qty)) {
        pick = i; pickRegret = regret; pickOffer = feas[0] || null;
      }
    }
    left.delete(pick);
    if (pickOffer) {
      greedy[pick] = pickOffer.o.id;
      cap.set(pickOffer.o.id, cap.get(pickOffer.o.id) - dests[pick].qty);
    }
  }
  const costOf = (assign) => assign.reduce((t, oid, i) => t + (oid === null ? PENALTY * dests[i].qty
    : offers.find((o) => o.id === oid).cost[dests[i].id] * dests[i].qty), 0);
  let best = greedy.slice();
  let bestCost = costOf(best);

  // Branch & Bound: ปลายทางปริมาณมาก/ตัวเลือกน้อยก่อน
  const order = dests.map((_, i) => i).sort((a, b) => cands[a].length - cands[b].length || dests[b].qty - dests[a].qty);
  const suffixLower = new Array(order.length + 1).fill(0);
  for (let k = order.length - 1; k >= 0; k -= 1) suffixLower[k] = suffixLower[k + 1] + lower[order[k]];
  const capLeft = new Map(offers.map((o) => [o.id, o.capacity]));
  const cur = new Array(dests.length).fill(null);
  let nodes = 0;
  let complete = true;
  const dfs = (k, acc) => {
    nodes += 1;
    if (nodes > NODE_LIMIT) { complete = false; return; }
    if (acc + suffixLower[k] >= bestCost - EPS) return;
    if (k === order.length) { best = cur.slice(); bestCost = acc; return; }
    const i = order[k];
    for (const x of cands[i]) {
      if (capLeft.get(x.o.id) + EPS >= dests[i].qty) {
        capLeft.set(x.o.id, capLeft.get(x.o.id) - dests[i].qty);
        cur[i] = x.o.id;
        dfs(k + 1, acc + x.c);
        cur[i] = null;
        capLeft.set(x.o.id, capLeft.get(x.o.id) + dests[i].qty);
        if (!complete) return;
      }
    }
    dfs(k + 1, acc + PENALTY * dests[i].qty); // ปล่อยให้ fallback แบ่งหลายข้อเสนอ
  };
  dfs(0, 0);
  return { assign: best, nodes, exact: complete };
}

/**
 * แบ่งให้น้อยชิ้นที่สุดก่อน แล้วถูกที่สุดในจำนวนชิ้นนั้น: k = จำนวนข้อเสนอน้อยที่สุดที่กำลังรวมพอ
 * → ทุกชุด k ข้อเสนอ (ไม่เกิน COMBO_LIMIT) เติมจากถูกไปแพง เลือกชุดที่ถูกที่สุด · กำลังรวมไม่พอ = ใช้ทุกข้อเสนอ (ถูกก่อน)
 * คืนรายการข้อเสนอเรียงตามลำดับเติม
 */
const COMBO_LIMIT = 20000;
function fewestPieces(need, opts) {
  const cheap = (list) => list.slice().sort((a, b) => a.c - b.c);
  const fillCost = (list) => {
    let left = need;
    let cost = 0;
    for (const x of cheap(list)) { const t = Math.min(left, x.cap); cost += t * x.c; left -= t; if (left <= EPS) break; }
    return cost;
  };
  const byCap = opts.slice().sort((a, b) => b.cap - a.cap);
  let k = 0;
  let sum = 0;
  while (k < byCap.length && sum + EPS < need) { sum += byCap[k].cap; k += 1; }
  if (sum + EPS < need) return cheap(opts);
  let best = null;
  let bestCost = Infinity;
  let count = 0;
  const pick = [];
  const walk = (start, capSum) => {
    if (count > COMBO_LIMIT) return;
    if (pick.length === k) {
      count += 1;
      if (capSum + EPS >= need) {
        const c = fillCost(pick);
        if (c < bestCost - EPS) { bestCost = c; best = pick.slice(); }
      }
      return;
    }
    for (let j = start; j <= opts.length - (k - pick.length); j += 1) {
      pick.push(opts[j]);
      walk(j + 1, capSum + opts[j].cap);
      pick.pop();
    }
  };
  walk(0, 0);
  return cheap(best || byCap.slice(0, k));
}

function optimize({ destinations, offers }) {
  const dests = (destinations || []).filter((d) => Number(d.qty) > 0).map((d) => ({ id: String(d.id), qty: Number(d.qty) }));
  let pool = (offers || []).filter((o) => Number(o.capacity) > 0).map((o) => ({
    id: String(o.id), sellerId: String(o.sellerId), capacity: Number(o.capacity), minQty: Number(o.minQty || 0),
    cost: Object.fromEntries(Object.entries(o.cost || {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => [String(k), Number(v)])),
  }));
  const excluded = [];
  let result;
  for (let round = 0; round <= (offers || []).length; round += 1) {
    const { assign, nodes, exact } = solveWhole(dests, pool);
    const assignments = [];
    const capLeft = new Map(pool.map((o) => [o.id, o.capacity]));
    assign.forEach((oid, i) => {
      if (oid === null) return;
      const o = pool.find((x) => x.id === oid);
      capLeft.set(oid, capLeft.get(oid) - dests[i].qty);
      assignments.push({ destId: dests[i].id, offerId: oid, sellerId: o.sellerId, qty: dests[i].qty, unitCost: o.cost[dests[i].id], split: false });
    });
    // fallback: ปลายทางที่ไม่มีข้อเสนอใดรับได้ครบ → แบ่งให้น้อยชิ้นที่สุด แล้วถูกที่สุด (fewestPieces)
    const shortfall = [];
    assign.map((oid, i) => (oid === null ? i : -1)).filter((i) => i >= 0)
      .sort((a, b) => dests[b].qty - dests[a].qty)
      .forEach((i) => {
        let need = dests[i].qty;
        const dest = dests[i].id;
        const opts = pool.filter((o) => o.cost[dest] !== undefined && capLeft.get(o.id) > EPS)
          .map((o) => ({ o, cap: capLeft.get(o.id), c: o.cost[dest] }));
        for (const x of fewestPieces(need, opts)) {
          const take = Math.min(need, x.cap);
          capLeft.set(x.o.id, capLeft.get(x.o.id) - take);
          need -= take;
          assignments.push({ destId: dest, offerId: x.o.id, sellerId: x.o.sellerId, qty: take, unitCost: x.c, split: true });
        }
        if (need > EPS) shortfall.push({ destId: dests[i].id, qty: Math.round(need * 1000) / 1000 });
      });
    // ขั้นต่ำของคลัง: ได้น้อยกว่าขั้นต่ำ → ตัดคลังที่ขาดมากที่สุดออกแล้วคำนวณใหม่
    const used = new Map();
    assignments.forEach((a) => used.set(a.offerId, (used.get(a.offerId) || 0) + a.qty));
    const under = pool.filter((o) => o.minQty > 0 && used.has(o.id) && used.get(o.id) + EPS < o.minQty)
      .sort((a, b) => (a.minQty - used.get(a.id)) - (b.minQty - used.get(b.id))).reverse();
    if (under.length) {
      excluded.push({ offerId: under[0].id, reason: 'below_min_qty', allocated: used.get(under[0].id), min_qty: under[0].minQty });
      pool = pool.filter((o) => o.id !== under[0].id);
      // eslint-disable-next-line no-continue
      continue;
    }
    assignments.forEach((a) => { a.amount = r2(a.qty * a.unitCost); });
    result = {
      assignments,
      shortfall,
      totalCost: r2(assignments.reduce((t, a) => t + a.amount, 0)),
      totalQty: assignments.reduce((t, a) => t + a.qty, 0),
      excludedOffers: excluded,
      method: exact ? 'branch_and_bound' : 'branch_and_bound_limited',
      nodes,
    };
    break;
  }
  return result;
}

/**
 * แผนเปรียบเทียบ: แผนที่คำนวณ (หลายราย) vs ผู้ขายรายเดียวที่ดีที่สุด (ใช้ได้ทุกคลังของตน) vs ราคาฐานเดิมของสหกรณ์
 * baselines: { [destId]: unitPrice } (ไม่บังคับ)
 */
function comparePlans({ destinations, offers, baselines = {} }) {
  const plan = optimize({ destinations, offers });
  const sellers = [...new Set((offers || []).map((o) => String(o.sellerId)))];
  let bestSingle = null;
  for (const s of sellers) {
    const only = optimize({ destinations, offers: offers.filter((o) => String(o.sellerId) === s) });
    if (only.shortfall.length === 0 && (!bestSingle || only.totalCost < bestSingle.totalCost)) {
      bestSingle = { sellerId: s, totalCost: only.totalCost, totalQty: only.totalQty };
    }
  }
  const byDest = new Map();
  plan.assignments.forEach((a) => byDest.set(a.destId, (byDest.get(a.destId) || 0) + a.amount));
  let baseQty = 0;
  let baseCost = 0;
  let planCost = 0;
  (destinations || []).forEach((d) => {
    const b = Number(baselines[String(d.id)]);
    const shortfall = plan.shortfall.some((x) => x.destId === String(d.id));
    if (b > 0 && byDest.has(String(d.id)) && !shortfall) {
      baseQty += Number(d.qty);
      baseCost += b * Number(d.qty);
      planCost += byDest.get(String(d.id));
    }
  });
  return {
    plan,
    alternatives: {
      best_single_seller: bestSingle && {
        seller_id: bestSingle.sellerId, total_cost: bestSingle.totalCost,
        extra_cost: plan.shortfall.length ? null : r2(bestSingle.totalCost - plan.totalCost),
      },
    },
    baseline: baseQty > 0 ? {
      covered_qty: baseQty, baseline_cost: r2(baseCost), plan_cost: r2(planCost), savings: r2(baseCost - planCost),
      savings_percent: baseCost > 0 ? Math.round(((baseCost - planCost) / baseCost) * 10000) / 100 : null,
    } : null,
  };
}

module.exports = { optimize, comparePlans };
