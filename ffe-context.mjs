import { ageBins, warningMatches } from "./fire-context.mjs";
export const ffeStatusLabels={
  confirmed:"Confirmed FFE", no_declaration_found:"No declaration found",
  initial_unverified:"Initial product unverified", open:"Lifecycle still open",
  index_only_pending:"IEM index candidate · text verification pending", ambiguous_pending:"Ambiguous declaration association", pending:"Context pending"
};
export function indexFFE(raw){
  if(raw?.schema_version!==1 || !raw.records || !raw.counts || !Number.isFinite(Date.parse(raw.checked_through_utc)) ||
      !Number.isFinite(Date.parse(raw.checked_utc))) throw Error("Invalid FFE context");
  const records=Object.values(raw.records);
  if(!records.length || Object.values(raw.counts).reduce((a,b)=>a+b,0)!==records.length)throw Error("Incomplete FFE context");
  for(const r of records){
    if(!Object.hasOwn(ffeStatusLabels,r.status)||!Number.isFinite(Date.parse(r.issued_utc)))throw Error("Invalid FFE record");
    if(r.status==="confirmed" && (!r.declaration || !Number.isFinite(Date.parse(r.declaration.declared_utc)) ||
       !["initial","follow_up"].includes(r.declaration.stage)||!Number.isFinite(r.declaration.delay_minutes)))
      throw Error("Invalid FFE declaration");
  }
  return raw;
}
export function ffeRecord(p,ctx){
  const r=ctx?.records?.[p.event_uid];
  return r && r.issued_utc===p.issued_utc && r.initial_expiry_utc===(p.expired_utc??null)?r:null;
}
export function median(values){
  if(!values.length)return null;
  const a=[...values].sort((a,b)=>a-b),i=Math.floor(a.length/2);
  return a.length%2?a[i]:(a[i-1]+a[i])/2;
}
export function ffeOverview(features,ctx,fireCtx=null,withAge=false){
  const records=[],status={},offices=new Set();
  const initialAges=[],otherAges=[];
  const agesAtFFE=[],delays=[];
  let initial=0,upgraded=0,postfire=0,mapped=0;
  for(const f of features){
    const p=f.properties,r=ffeRecord(p,ctx),d=r?.declaration,key=r?.status||"pending";
    status[key]=(status[key]||0)+1;
    if(d && key==="confirmed"){
      records.push({feature:f,record:r,declaration:d});
      offices.add(p.wfo);
      if(d.stage==="initial") initial++;else {upgraded++;delays.push(d.delay_minutes);}
      if(d.postfire_text)postfire++;
      if(d.geometry)mapped++;
      if(withAge){
        const sourceAges=warningMatches(p,fireCtx).map(m=>m.age_days);
        initialAges.push(...sourceAges);
        agesAtFFE.push(...warningMatches({...p,issued_utc:d.declared_utc},fireCtx).map(m=>m.age_days));
      }
    }else if(withAge && key==="no_declaration_found") otherAges.push(...warningMatches(p,fireCtx).map(m=>m.age_days));
  }
  records.sort((a,b)=>b.declaration.declared_utc.localeCompare(a.declaration.declared_utc));
  const known=records.length+(status.no_declaration_found||0);
  const ageDist=ageBins.map(b=>({...b,ffe:0,other:0}));
  for(const n of initialAges)ageDist.find(b=>n<=b.max).ffe++;
  for(const n of otherAges)ageDist.find(b=>n<=b.max).other++;
  return {records,status,known,unknown:features.length-known,initial,upgraded,postfire,mapped,officeCount:offices.size,
    share:known?100*records.length/known:null,medianDelay:median(delays),medianAge:median(agesAtFFE),
    agePairs:agesAtFFE.length,ageDist,ffeAgePairs:initialAges.length,otherAgePairs:otherAges.length};
}
