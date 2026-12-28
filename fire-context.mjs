export const scarKey = (value) => String(value ?? "").normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
  .replace(/\s+(?:burn scar|fire scar|wildfire|fire)$/, "");
export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return "";
  const d = new Date(value+"T00:00:00Z");
  return Number.isFinite(+d) && d.toISOString().slice(0,10) === value ? value : "";
}
export function matchesArchive(p, {from="", to="", scar=""}={}) {
  const date = p.issued_utc.slice(0,10);
  const q = scarKey(scar);
  return (!from || date>=from) && (!to || date<=to) &&
    (!q || (p.burn_scars || []).some(n => scarKey(n).includes(q)));
}
export function ageDays(issued, start) {
  const a=validDate(issued?.slice(0,10)), b=validDate(start);
  if (!a || !b) return null;
  const n=(Date.parse(a)-Date.parse(b))/86400000;
  return n>=0 ? n : null;
}
export const ageBins = [
  {label:"0–30 days", max:30}, {label:"31–90 days", max:90},
  {label:"91–180 days", max:180}, {label:"181–365 days", max:365},
  {label:"366–730 days", max:730}, {label:"731+ days", max:Infinity},
];
export function indexContext(raw) {
  if (raw?.schema_version !== 1 || !Array.isArray(raw.fires) || !raw.links || !raw.status ||
      !raw.sources || !Number.isFinite(Date.parse(raw.checked_utc))) throw Error("Invalid fire context");
  const fires = new Map(raw.fires.map(f => [f.properties.id,f]));
  if (fires.size !== raw.fires.length || !fires.size ||
      Object.values(raw.links).some(ids => !Array.isArray(ids) || ids.some(id => !fires.has(id))))
    throw Error("Invalid fire context links");
  return {...raw, fireIndex:fires};
}
export function warningMatches(p, ctx) {
  return (ctx?.links[p.event_uid] || []).flatMap(id => {
    const f=ctx.fireIndex.get(id), days=ageDays(p.issued_utc,f?.properties.start_date);
    return f && days!==null ? [{...f.properties, age_days:days}] : [];
  });
}
export function summarizeAges(features, ctx) {
  const bins=ageBins.map(b=>({...b,count:0})), fires=new Map();
  let linked=0, pairs=0, partial=0, ambiguous=0, pending=0, unmatched=0;
  for (const {properties:p} of features) {
    const matches=warningMatches(p,ctx);
    const status=ctx?.status[p.event_uid];
    if (matches.length) {
      linked++;
      if (status?.startsWith("partial")) partial++;
    } else if (!status) pending++;
    else if (status==="ambiguous") ambiguous++;
    else unmatched++;
    for (const m of matches) {
      pairs++;
      bins.find(b=>m.age_days<=b.max).count++;
      if (!fires.has(m.id)) fires.set(m.id,{...m,ages:[],uids:[]});
      const f=fires.get(m.id); f.ages.push(m.age_days); f.uids.push(p.event_uid);
    }
  }
  return {bins, fires:[...fires.values()].map(f=>{
    f.ages.sort((a,b)=>a-b);
    const k=Math.floor(f.ages.length/2);
    return {...f,count:f.ages.length,median:f.ages.length%2?f.ages[k]:(f.ages[k-1]+f.ages[k])/2};
  }).sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name)), linked, pairs, partial, ambiguous, pending, unmatched};
}
