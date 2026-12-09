// flyhead.js — 「飛頭」合體（2026-12-09，新卡洛兒試做）
// 頭檔＋身體檔＋頭飾檔，在載入時合成一個普通的 {json, textures}，交給 inochi-full.js / inochi-lite.js 的 Puppet。
// 只做資料合併、不改執行器：
//   * 身體 Root 當根；頭檔 Root 底下的節點（Head…）接到身體 Root；頭飾檔的 Head 底下節點接到頭的 Head 底下
//   * 貼圖接在後面、Part 的貼圖索引加位移；uuid 撞到就換新的（綁定、物理、遮罩、動畫一起改）
//   * 參數同名合併（綁定接在一起）；同名但軸點不同時另存一份並在 console 警告
//   * 接合點：身體的 Node「脖子_接合點」的所有綁定複製一份給頭的 Head 節點，Head 位置改成接合點位置
//     → 身體擺動、彎腰、蹲、跳時頭每格跟著接合點走；轉頭、表情參數只綁在頭檔
// 用法：const d = mergeFlyhead({ body, head, hats: [..] }, { anchor: '脖子_接合點', headNode: 'Head', set: {...} })
//       const p = new Puppet(d); for (const [k, v] of Object.entries(d.fixed)) p.set(k, v);

const NOTEX = 4294967295;

function walk(n, fn, parent = null) { fn(n, parent); for (const c of n.children || []) walk(c, fn, n); }

export function mergeFlyhead({ body, head, hats = [] }, opt = {}) {
  const ANCHOR = opt.anchor || '脖子_接合點', HEAD = opt.headNode || 'Head';
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const out = clone(body.json);
  const textures = [...body.textures];
  const used = new Set(); walk(out.nodes, (n) => used.add(n.uuid));
  const byName = new Map(out.param.map((p) => [p.name, p]));
  const usedP = new Set(out.param.map((p) => p.uuid));
  let seed = 1980000001;
  const fresh = (set) => { while (set.has(seed)) seed++; set.add(seed); return seed++; };

  function graft(src, pick) {               // src {json, textures}; pick(root) -> [[node, newParent], ...]
    const j = clone(src.json), tOff = textures.length;
    textures.push(...src.textures);
    const umap = new Map(), pmap = new Map();
    walk(j.nodes, (n) => {
      if (n === j.nodes) return;
      if (used.has(n.uuid)) { const u = fresh(used); umap.set(n.uuid, u); n.uuid = u; } else used.add(n.uuid);
      if (n.textures) n.textures = n.textures.map((t) => (t === NOTEX || typeof t !== 'number' ? t : t + tOff));
    });
    for (const p of j.param) {                // params: merge by name (same axis points) or add
      const have = byName.get(p.name);
      const sameAxes = have && JSON.stringify(have.axis_points) === JSON.stringify(p.axis_points) && have.is_vec2 === p.is_vec2;
      const bs = p.bindings.map((b) => ({ ...b, node: umap.get(b.node) ?? b.node }));
      if (have && sameAxes) { have.bindings.push(...bs); pmap.set(p.uuid, have.uuid); continue; }
      if (have) console.warn('flyhead: param axes differ, kept separate:', p.name);
      const q = { ...p, bindings: bs };
      if (usedP.has(q.uuid)) q.uuid = fresh(usedP); else usedP.add(q.uuid);
      if (have) q.name = p.name + ' #' + q.uuid;
      pmap.set(p.uuid, q.uuid); out.param.push(q); byName.set(q.name, q);
    }
    walk(j.nodes, (n) => {
      if (n.type === 'SimplePhysics' && pmap.has(n.param)) n.param = pmap.get(n.param);
      for (const m of n.masks || []) if (umap.has(m.source)) m.source = umap.get(m.source);
    });
    for (const [k, a] of Object.entries(j.animations || {})) {
      out.animations = out.animations || {};
      const lanes = (a.lanes || []).map((l) => ({ ...l, uuid: pmap.get(l.uuid) ?? l.uuid }));
      if (out.animations[k]) out.animations[k].lanes.push(...lanes); else out.animations[k] = { ...a, lanes };
    }
    for (const [n, parent] of pick(j.nodes)) parent.children = [...(parent.children || []), n];
  }

  // 1. head: its Root children go under the body Root
  graft(head, (r) => (r.children || []).map((n) => [n, out.nodes]));
  let headNode = null, anchor = null;
  walk(out.nodes, (n) => { if (n.name === HEAD && n.type === 'Node' && !headNode) headNode = n; if (n.name === ANCHOR) anchor = n; });
  if (!headNode) throw new Error('flyhead: head file has no node ' + HEAD);
  // 2. hats: the nodes under each hat file's Head go under the head's Head
  for (const h of hats) graft(h, (r) => {
    const hh = (r.children || []).find((n) => n.name === HEAD);
    return hh ? (hh.children || []).map((n) => [n, headNode]) : (r.children || []).map((n) => [n, headNode]);
  });
  // 3. joint: Head rides on the body's neck anchor
  if (anchor) {
    headNode.transform = { ...headNode.transform, trans: [...anchor.transform.trans] };
    for (const p of out.param) {
      const add = p.bindings.filter((b) => b.node === anchor.uuid).map((b) => ({ ...clone(b), node: headNode.uuid }));
      p.bindings.push(...add);
    }
  } else console.warn('flyhead: body has no ' + ANCHOR + ' — head stays at its own position');
  out.meta = { ...out.meta, name: opt.name || body.json.meta?.name?.replace(/_body_.*$/, '') || 'flyhead' };   // new_carol_body_x -> new_carol（Demo 黑褲襪等依角色名的播放器功能）
  return { json: out, textures, fixed: opt.set || {} };
}

// 讀 new_carol_parts.json 的預設組合 -> {head, body, hats, set}
export function presetFromManifest(man, pick) {
  const pr = typeof pick === 'string' ? man.presets[pick] : pick;
  const set = { ...(man.bodies[pr.body].set || {}), ...(man.head.styles[pr.head] || {}) };
  for (const h of pr.hats || []) Object.assign(set, man.hats[h]?.headParams || {});
  return { head: man.head.file, body: man.bodies[pr.body].file, hats: (pr.hats || []).map((h) => man.hats[h].file), set };
}
