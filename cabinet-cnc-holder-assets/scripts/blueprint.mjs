// REV 02 blueprint: side elevation | longitudinal section A-A | end view |
// dimension schedule. Drawn from the generator profile only (no mesh
// projection, no invented edges). Section A-A is a true section: hatched
// body/nut, solid collet/tool, conventional thread lines.

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const n1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
const n2 = (v) => (Math.round(v * 100) / 100).toFixed(2).replace(/\.?0+$/, '');
import { taperTipZ, radiusAt } from '../generators/holder.mjs';

export function renderHolderBlueprint(def, generated) {
  const g = def.geometry;
  const pm = generated.profile;
  const { outer, nutOuter, nutInner, nutStart, stud, bodyInner, collet, tool } = pm;
  const GL = g.gauge_length;
  const tipZ = taperTipZ(def);
  const proj = g.pull_stud_thread ? g.pull_stud_profile.installed_projection_mm : 0;
  const asmMinZ = g.pull_stud_thread ? tipZ - proj : tipZ;
  const asmMaxZ = tool.outerZ;
  const zMin = asmMinZ - 2, zMax = asmMaxZ + 2;
  const maxR = Math.max(g.nut_diameter, g.flange_diameter) / 2;
  const maxD = 2 * maxR;
  const W = 1200, H = 960;
  const sy = 540 / (zMax - zMin);
  const sx = Math.min(sy, 150 / maxR);
  const Y = (z) => 660 - (z - zMin) * sy;
  const mirror = (stations) => [...stations].reverse().map(([r, z]) => [-r, z]);
  const outlineAt = (cx, stations) => [...stations, ...mirror(stations)]
    .map(([r, z], i) => `${i ? 'L' : 'M'}${(cx + r * sx).toFixed(1)},${Y(z).toFixed(1)}`).join(' ') + ' Z';
  const vdim = (x, z0, z1, label, mode) => {
    const y0 = Y(z0).toFixed(1), y1 = Y(z1).toFixed(1), mid = ((Y(z0) + Y(z1)) / 2).toFixed(1);
    const lab = mode === 'rot'
      ? `<text x="${x - 9}" y="${mid}" font-size="15" fill="#14181D" text-anchor="middle" transform="rotate(-90 ${x - 9} ${mid})">${esc(label)}</text>`
      : `<text x="${x - 10}" y="${(+mid + 5).toFixed(1)}" font-size="13" text-anchor="end" fill="#14181D">${esc(label)}</text>`;
    return `<line x1="${x}" y1="${y0}" x2="${x}" y2="${y1}" stroke="#3D454E" stroke-width="1.1" marker-start="url(#arr)" marker-end="url(#arr)"/>${lab}`;
  };
  const chainLine = (cx) => `<line x1="${cx}" y1="114" x2="${cx}" y2="666" stroke="#8A95A0" stroke-width="1" stroke-dasharray="16 5 3 5"/>`;
  const datum = (x0, x1, cx) => `<line x1="${x0}" y1="${Y(0).toFixed(1)}" x2="${x1}" y2="${Y(0).toFixed(1)}" stroke="#C0392B" stroke-width="1.2" stroke-dasharray="7 4"/>`;
  const datumLabel = (x) => `<text x="${x}" y="112" font-size="13" font-weight="600" fill="#C0392B">DATUM — GAUGE PLANE z=0</text>`;
  const studVisible = stud ? [[stud[1][0], tipZ], ...stud.filter(([r, z]) => r > 0 && z < tipZ)] : null;
  const toolStations = [[tool.radius, tool.innerZ], [tool.radius, tool.outerZ - 1.2], [tool.radius - 1.2, tool.outerZ]];
  const nutOuterPos = nutOuter.filter(([r]) => r > 0);

  // ---- SIDE ELEVATION (cx=228)
  const cxE = 228;
  const colletHidden = [
    `M${(cxE + g.collet_diameter / 2 * sx).toFixed(1)},${Y(collet.frontZ).toFixed(1)} L${(cxE + g.collet_diameter / 2 * sx).toFixed(1)},${Y(collet.taperStartZ).toFixed(1)} L${(cxE + collet.outer[1][0] * sx).toFixed(1)},${Y(collet.backZ).toFixed(1)}`,
    `M${(cxE - g.collet_diameter / 2 * sx).toFixed(1)},${Y(collet.frontZ).toFixed(1)} L${(cxE - g.collet_diameter / 2 * sx).toFixed(1)},${Y(collet.taperStartZ).toFixed(1)} L${(cxE - collet.outer[1][0] * sx).toFixed(1)},${Y(collet.backZ).toFixed(1)}`,
  ].join(' ');
  const zArrowX = cxE + tool.radius * sx + 26;
  const elevation = `
<path d="${outlineAt(cxE, outer)}" fill="#D9DEE3" stroke="#14181D" stroke-width="1.4"/>
<path d="${outlineAt(cxE, nutOuterPos)}" fill="#3A3F45" stroke="#14181D" stroke-width="1.2"/>
<path d="${colletHidden}" fill="none" stroke="#8A95A0" stroke-width="1.1" stroke-dasharray="5 4"/>
<path d="${outlineAt(cxE, toolStations)}" fill="#9AA3AB" stroke="#14181D" stroke-width="1.2"/>
${studVisible ? `<path d="${outlineAt(cxE, studVisible)}" fill="#8E959C" stroke="#14181D" stroke-width="1.1"/>` : ''}
${chainLine(cxE)}
${datum(56, 400, cxE)}
${datumLabel(60)}
<line x1="${zArrowX.toFixed(1)}" y1="${Y(asmMaxZ - 12).toFixed(1)}" x2="${zArrowX.toFixed(1)}" y2="${Y(asmMaxZ + 1).toFixed(1)}" stroke="#3D454E" stroke-width="1.2" marker-end="url(#arr)"/>
<text x="${(zArrowX + 7).toFixed(1)}" y="${Y(asmMaxZ - 4).toFixed(1)}" font-size="15" font-weight="600" fill="#14181D">+Z</text>
${vdim(cxE - 170, 0, GL, `GL ${n1(GL)}`, 'rot')}
${vdim(cxE + 170, asmMinZ, asmMaxZ, `OVERALL ${n1(asmMaxZ - asmMinZ)}`, 'rot')}`;

  // ---- SECTION A-A (cx=596)
  const cxS = 596;
  const gz = collet.groove.z;
  const bodySection = [...outer, ...[...bodyInner].reverse()];
  const nutSection = [...nutOuterPos, [nutInner.faceOpeningR, GL], [nutInner.frontBoreR, gz + 0.5], [nutInner.ringLandR, gz - 0.5], [nutInner.threadBoreR, nutStart]];
  const colletSection = [[collet.outer[1][0], collet.backZ], [g.collet_diameter / 2, collet.taperStartZ], [g.collet_diameter / 2, collet.frontZ], [tool.radius + 0.03, collet.frontZ], [tool.radius + 0.03, collet.backZ]];
  const threadLines = [nutInner.threadBoreR, nutInner.threadBoreR + 0.8].flatMap((r) => [1, -1].map((s) =>
    `<line x1="${(cxS + s * r * sx).toFixed(1)}" y1="${Y(nutStart + 1).toFixed(1)}" x2="${(cxS + s * r * sx).toFixed(1)}" y2="${Y(gz - 2).toFixed(1)}" stroke="#3A3F45" stroke-width="0.8"/>`)).join('\n');
  const dimXs = cxS + 180;
  const flangeLeaderZ = def.interface === 'ISO20' ? 13.5 : def.interface === 'HSK63F' ? 11.5 : 5.5;
  const leadersS = [
    { z: GL - 3, r: g.nut_diameter / 2 - 1.5, text: `nut Ø${n1(g.nut_diameter)} × ${g.nut_thread}` },
    { z: flangeLeaderZ, r: g.flange_diameter / 2, text: `flange Ø${n1(g.flange_diameter)}` },
    { z: collet.taperStartZ - 2, r: radiusAt(collet.outer, collet.taperStartZ - 2), text: `collet ${g.collet_series} Ø${n1(g.collet_diameter)}` },
    { z: GL + 22, r: tool.radius, text: `tool Ø${n1(g.installed_tool_diameter_mm)}` },
  ];
  const leaderElsS = leadersS.map((L) => {
    const y = Y(L.z), x0 = cxS + L.r * sx;
    return `<line x1="${x0.toFixed(1)}" y1="${y.toFixed(1)}" x2="${dimXs - 12}" y2="${y.toFixed(1)}" stroke="#8A95A0" stroke-width="1"/><circle cx="${x0.toFixed(1)}" cy="${y.toFixed(1)}" r="2.5" fill="#3D454E"/><text x="${dimXs - 6}" y="${(y - 5).toFixed(1)}" font-size="14" text-anchor="end" fill="#14181D">${esc(L.text)}</text>`;
  }).join('\n');
  const ratio = def.interface === 'HSK63F' ? '1:10' : '7:24';
  const section = `
<path d="${outlineAt(cxS, bodySection)}" fill="url(#hatch45)" stroke="#14181D" stroke-width="1.4"/>
<path d="${outlineAt(cxS, nutSection)}" fill="url(#hatchM45)" stroke="#14181D" stroke-width="1.2"/>
${threadLines}
<path d="${outlineAt(cxS, colletSection)}" fill="#C8A165" stroke="#14181D" stroke-width="1.2"/>
<path d="${outlineAt(cxS, toolStations)}" fill="#9AA3AB" stroke="#14181D" stroke-width="1.2"/>
${studVisible ? `<path d="${outlineAt(cxS, studVisible)}" fill="#B9BFC6" stroke="#14181D" stroke-width="1.1"/>` : ''}
${chainLine(cxS)}
${datum(432, 776, cxS)}
${datumLabel(436)}
${vdim(dimXs, tipZ, 0, `${n1(g.taper_length)} taper`, 'end')}
${vdim(dimXs, tool.innerZ, collet.frontZ, `INSERTION ${n1(tool.insertionMm)}`, 'end')}
${vdim(dimXs, GL, tool.outerZ, `STICKOUT ${n1(g.tool_stickout_mm)}`, 'end')}
${leaderElsS}`;

  // ---- END VIEW (centre 968,300)
  const ecx = 968, ecy = 300, er = 150 / maxR;
  const slotRects = Array.from({ length: g.nut_slots }, (_, i) => {
    const a = (360 * i) / g.nut_slots;
    const w = nutInner.slotW * er, h = (g.nut_diameter / 2 - nutInner.faceOpeningR) * er;
    const rad = ((nutInner.faceOpeningR + g.nut_diameter / 2) / 2) * er;
    return `<rect x="${(ecx - w / 2).toFixed(1)}" y="${(ecy - rad - h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="#3A3F45" transform="rotate(${a} ${ecx} ${ecy})"/>`;
  }).join('\n');
  const flatsEl = g.wrench_flats ? (() => {
    const rr = (g.flange_diameter / 2 - 3) * er, ay = (g.wrench_flats / 2) * er;
    const dx = Math.sqrt(Math.max(0, rr * rr - ay * ay));
    return `<circle cx="${ecx}" cy="${ecy}" r="${rr.toFixed(1)}" fill="none" stroke="#8A95A0" stroke-width="1.1" stroke-dasharray="5 4"/>
<line x1="${ecx - dx}" y1="${ecy - ay}" x2="${ecx + dx}" y2="${ecy - ay}" stroke="#3D454E" stroke-width="1.2"/>
<line x1="${ecx - dx}" y1="${ecy + ay}" x2="${ecx + dx}" y2="${ecy + ay}" stroke="#3D454E" stroke-width="1.2"/>`;
  })() : '';
  const detailLines = [
    `Taper: ${ratio} gauge Ø${g.taper_gauge_diameter} × ${n1(g.taper_length)} mm`,
    `Flange Ø${n1(g.flange_diameter)} mm`,
    g.pull_stud_thread ? `Pull stud ${g.pull_stud_thread}, head Ø${n1(g.pull_stud_profile.head_diameter)} neck Ø${n1(g.pull_stud_profile.neck_diameter)}` : 'Hollow taper — gripper groove Ø53 × 5 mm',
    ...(g.wrench_flats ? [`Wrench flats ${n1(g.wrench_flats)} AF on Ø24 collar, z 6.8–11.4`] : []),
  ];
  const endView = `
<line x1="${ecx - maxR * er - 18}" y1="${ecy}" x2="${ecx + maxR * er + 18}" y2="${ecy}" stroke="#8A95A0" stroke-width="1" stroke-dasharray="16 5 3 5"/>
<line x1="${ecx}" y1="${ecy - maxR * er - 18}" x2="${ecx}" y2="${ecy + maxR * er + 18}" stroke="#8A95A0" stroke-width="1" stroke-dasharray="16 5 3 5"/>
<circle cx="${ecx}" cy="${ecy}" r="${(maxR * er).toFixed(1)}" fill="#F4F6F8" stroke="#14181D" stroke-width="1.6"/>
${flatsEl}
<circle cx="${ecx}" cy="${ecy}" r="${(nutInner.faceOpeningR * er).toFixed(1)}" fill="none" stroke="#14181D" stroke-width="1.2"/>
<circle cx="${ecx}" cy="${ecy}" r="${(g.collet_diameter / 2 * er).toFixed(1)}" fill="none" stroke="#8A6D3B" stroke-width="1.1"/>
<circle cx="${ecx}" cy="${ecy}" r="${(tool.radius * er).toFixed(1)}" fill="#D9DEE3" stroke="#14181D" stroke-width="1.1"/>
${slotRects}
<line x1="${ecx - maxR * er}" y1="${ecy - maxR * er - 22}" x2="${ecx + maxR * er}" y2="${ecy - maxR * er - 22}" stroke="#3D454E" stroke-width="1.1" marker-start="url(#arr)" marker-end="url(#arr)"/>
<text x="${ecx}" y="${ecy - maxR * er - 30}" font-size="15" text-anchor="middle" fill="#14181D">Ø${n1(maxD)}</text>
<text x="${ecx}" y="${ecy + maxR * er + 26}" font-size="13" text-anchor="middle" fill="#5A6570">END VIEW (from tool end)${Math.abs(er - sx) > 0.01 ? ' — not to scale with side views' : ''}</text>
<text x="812" y="536" font-size="16" font-weight="700" fill="#14181D">INTERFACE DETAILS</text>
${detailLines.map((t, i) => `<text x="812" y="${562 + i * 24}" font-size="14.5" fill="#14181D">${esc(t)}</text>`).join('\n')}`;

  // ---- DIMENSION SCHEDULE
  const taperSrc = def.interface === 'ISO20' ? '~DamenCNC 3066 proportions' : def.interface === 'HSK63F' ? 'Bright DIN 69893 HSK-F' : '7:24 steep taper';
  const schedRows = [
    ['Gauge length', `${n2(GL)} mm`, 'gauge plane z=0 → nut face'],
    ['Taper', `Ø${g.taper_gauge_diameter} × ${n1(g.taper_length)} mm ${ratio}`, taperSrc],
    ['Flange', `Ø${n1(g.flange_diameter)} mm`, 'interface template'],
    ['Nut', `Ø${n1(g.nut_diameter)} × ${g.nut_thread}, ${g.nut_slots} slots (slotted)`, 'maker table'],
    ['Collet (installed)', `${g.collet_series} Ø${n1(g.collet_diameter)} × ${n1(g.collet_length)} mm, bore Ø${n2(g.installed_tool_diameter_mm)}`, `family ${n2(g.clamp_range_mm[0])}–${n2(g.clamp_range_mm[1])} mm ≠ installed bore`],
    ['Tool', `Ø${n2(g.installed_tool_diameter_mm)} shank, stickout ${n1(g.tool_stickout_mm)} mm, insertion ${n1(tool.insertionMm)} mm`, 'preset shank stub'],
    ['Retention', g.pull_stud_thread ? `pull stud ${g.pull_stud_thread} head Ø${n1(g.pull_stud_profile.head_diameter)} neck Ø${n1(g.pull_stud_profile.neck_diameter)} proj ${n1(g.pull_stud_profile.installed_projection_mm)}` : 'hollow taper, gripper groove Ø53 × 5 mm', g.pull_stud_thread ? 'pull stud profile' : 'Bright HSK-F d3/l2'],
    ['Envelope', `~max R ${n1(maxR)} mm, z0–${n2(GL)}`, 'derived from profileModel'],
  ];
  const sched = schedRows.map(([p, v, s], i) => {
    const y = 754 + i * 16;
    return `<text x="64" y="${y}" font-size="13" fill="#5A6570">${esc(p)}</text><text x="418" y="${y}" font-size="13" fill="#14181D">${esc(v)}</text><text x="776" y="${y}" font-size="13" fill="#5A6570">${esc(s)}</text>`;
  }).join('\n');
  const src0 = def.sources[0].title;
  const srcText = src0.length > 110 ? `${src0.slice(0, 110)}…` : src0;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif">
<defs>
<marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#3D454E"/></marker>
<pattern id="hatch45" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="#EEF1F4"/><line x1="0" y1="0" x2="0" y2="7" stroke="#7A858F" stroke-width="1"/></pattern>
<pattern id="hatchM45" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="7" height="7" fill="#E6E9EC"/><line x1="0" y1="0" x2="0" y2="7" stroke="#6E777F" stroke-width="1"/></pattern>
</defs>
<rect width="${W}" height="${H}" fill="#FFFFFF"/>
<text x="48" y="44" font-size="26" font-weight="700" fill="#14181D">${esc(def.interface)} – ${esc(g.collet_series)} – ${n2(GL)}</text>
<text x="1152" y="44" font-size="16" text-anchor="end" fill="#5A6570">REV 02 · mm</text>
<line x1="48" y1="62" x2="1152" y2="62" stroke="#14181D" stroke-width="1.4"/>
<rect x="48" y="62" width="1104" height="626" fill="none" stroke="#14181D" stroke-width="1.2"/>
<line x1="408" y1="62" x2="408" y2="688" stroke="#14181D" stroke-width="1.2"/>
<line x1="784" y1="62" x2="784" y2="688" stroke="#14181D" stroke-width="1.2"/>
<text x="228" y="92" font-size="17" font-weight="600" text-anchor="middle" fill="#14181D">SIDE ELEVATION</text>
<text x="596" y="92" font-size="17" font-weight="600" text-anchor="middle" fill="#14181D">SECTION A–A</text>
<text x="968" y="92" font-size="17" font-weight="600" text-anchor="middle" fill="#14181D">END VIEW</text>
${elevation}
${section}
${endView}
<line x1="48" y1="688" x2="1152" y2="688" stroke="#14181D" stroke-width="1.2"/>
<text x="48" y="714" font-size="17" font-weight="700" fill="#14181D">DIMENSION SCHEDULE</text>
<text x="64" y="736" font-size="12.5" fill="#5A6570">PARAMETER</text><text x="418" y="736" font-size="12.5" fill="#5A6570">VALUE</text><text x="776" y="736" font-size="12.5" fill="#5A6570">DATUM / SOURCE</text>
<line x1="48" y1="742" x2="1152" y2="742" stroke="#D4DAE0" stroke-width="1"/>
${sched}
<line x1="48" y1="868" x2="1152" y2="868" stroke="#14181D" stroke-width="1.2"/>
<text x="48" y="890" font-size="13.5" fill="#14181D">SOURCE: ${esc(srcText)}</text>
<text x="48" y="908" font-size="13.5" fill="#5A6570">VERIFICATION: ILLUSTRATIVE — verified_manufacturer_spec: false; ~ = modelling preset</text>
<text x="1152" y="908" font-size="15" font-weight="700" text-anchor="end" fill="#14181D">ILLUSTRATIVE — NOT FOR MANUFACTURE</text>
<text x="48" y="936" font-size="14" fill="#5A6570">cabinet-cnc-holder-assets · ${esc(def.id)} · axis +Z · units mm · visual asset only — never for feeds, collision or machine safety</text>
</svg>
`;
}
