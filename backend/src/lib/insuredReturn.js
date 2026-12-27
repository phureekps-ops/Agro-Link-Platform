// One cargo certificate per single-stop shipment. Only the designated verified
// insurer can attest an existing policy. No policy is issued or billed here.
const { httpErr } = require('./fleetBooking');
const fail = (error) => { throw httpErr(409, error); };
const read = j => j.quote?.insuredReturn;
const validAmount = n => typeof n === 'number' && n > 0 && n <= 1e10 && Number(n.toFixed(2)) === n;
const eligible = `o.kyb_status='Verified' AND (o.org_type='InsuranceCompany' OR EXISTS
 (SELECT 1 FROM identity.organization_role r WHERE r.org_id=o.org_id AND r.role_type='InsuranceCompany' AND r.status='Verified'))`;
async function insurers(c, org) {
  return (await c.query(`SELECT o.org_id, o.org_name FROM identity.organization o WHERE ${eligible}
    AND o.org_id IS DISTINCT FROM $1::uuid AND procurement.is_demo_org(o.org_id)=procurement.is_demo_org($1::uuid)
    ORDER BY o.org_name`, [org])).rows;
}
async function declare(c, me, b) {
  const company = (await insurers(c, me.type === 'organization' ? me.id : null)).find(x => x.org_id === b.insurer_id);
  if (!company || !validAmount(b.cargo_value) || b.cover_consent !== true || b.rig || b.border || b.contract_id || !b.pickup_time_from || !b.pickup_time_to) fail('invalid_cover_request');
  return { consent_at:new Date().toISOString(), insurer: company.org_id, name: company.org_name, value: b.cargo_value, status: 'pending' };
}
function covered(s, start, end) {
  return s?.status === 'verified' && s.damage === true && s.loss === true && validAmount(s.value) &&
    validAmount(s.limit) && s.limit >= s.value && Boolean(s.reference) &&
    Date.parse(s.from) <= +start && +start < +end && Date.parse(s.until) >= +end;
}
async function check(c, j, start, end) {
  const s = read(j);
  if (!covered(s, start, end) || !(await c.query(`SELECT 1 FROM identity.organization o WHERE o.org_id=$1 AND ${eligible}`, [s.insurer])).rowCount) fail('cargo_not_covered');
}
async function save(c, j, s) {
  await c.query("UPDATE procurement.transport_job SET quote=jsonb_set(quote,'{insuredReturn}',$2::jsonb), updated_at=now() WHERE job_id=$1", [j.job_id, JSON.stringify(s)]);
}
async function review(c, org, id, b) {
  const j = (await c.query("SELECT *,to_char(pickup_date,'YYYY-MM-DD') AS day FROM procurement.transport_job WHERE job_id=$1 AND quote->'insuredReturn'->>'insurer'=$2 FOR UPDATE", [id, org])).rows[0];
  if (!j) throw httpErr(404,'job_not_found');
  const s = read(j);
  const revoke = b.action === 'revoke';
  if (revoke ? s.status !== 'verified' : (j.status !== 'open' || s.status !== 'pending')) fail('review_closed');
  const at = new Date().toISOString();
  if (revoke || b.action === 'decline') {
    Object.assign(s, { status: revoke ? 'revoked' : 'declined', closed_at: at });
  } else {
    if (b.action !== 'verify' || b.all_carriers !== true || typeof b.reference !== 'string' || !/^[a-zA-Z0-9._/-]{3,45}$/.test(b.reference)) fail('invalid_certificate');
    Object.assign(s, { status:'verified', damage:b.damage, loss:b.loss, limit:b.limit, reference:b.reference, from:b.from, until:b.until, verified_at:at });
    const start = Date.parse(j.day+'T'+j.pickup_time_from+'+07:00');
    const end = Date.parse(j.day+'T'+j.pickup_time_to+'+07:00') + Number(j.duration_min)*60000;
    if (typeof b.from !== 'string' || typeof b.until !== 'string' || !covered(s,start,end) || end <= Date.now()) fail('invalid_certificate');
  }
  await save(c,j,s);
  return {status:s.status};
}
// Compare the direct and diverted trips with the same distance model.
// A stop behind the vehicle or unloading before pickup is not a passing trip.
function fits(b, j, vehicle, result, estimate) {
  const a=b, z=b.deadline, p={lat:+j.origin_lat,lng:+j.origin_lng}, q={lat:+j.dest_lat,lng:+j.dest_lng};
  if (!z || !vehicle || !(Number(vehicle.capacity_ton)>0) || z.kind !== 'other' || z.border_id || !['empty','partial','planned','regular'].includes(b.trip_mode) ||
      !Number.isFinite(b.available_kg) || b.available_kg < Number(j.weight_tons)*1000 || b.available_kg > Number(vehicle.capacity_ton)*1000 ||
      !Number.isFinite(b.max_detour_km) || b.max_detour_km < 0 || b.max_detour_km > 500 ||
      !Number.isFinite(+z.lat) || !Number.isFinite(+z.lng) || !Number.isFinite(+a.lat) || !Number.isFinite(+a.lng)) return false;
  const projection=t=>(t.lat-a.lat)*(z.lat-a.lat)+(t.lng-a.lng)*(z.lng-a.lng)*Math.cos(a.lat*Math.PI/180)**2;
  const km=(u,v)=>estimate(u,v).distance_km;
  const extra=Math.max(0,km(a,p)+km(p,q)+km(q,z)-km(a,z));
  result.route_extra_km=Math.round(extra*100)/100;
  return projection(p)>=-0.000001 && projection(q)>projection(p) && projection(q)<=projection(z)+0.000001 &&
    result.route_extra_km<=b.max_detour_km && covered(read(j),result.start_at,result.finish_at);
}


// Private bid metadata (only on protected trips). Never persist the driver's GPS.
// A new key invalidates any open confirmation dialog when a price is revised.
function encode(match,trip,key) {
  const latest=Math.min(+match.result.pickup_by,...match.result.checks.map(d=>+match.plan.start+(+d.limit- +d.arrive_at)));
  return JSON.stringify({key,latest,vehicle:match.vehicle.carrier_vehicle_id,mode:trip.trip_mode,
    start:+match.plan.start,end:+match.plan.end,extra:match.result.route_extra_km,
    expires:Math.min(latest,+match.plan.start+5*60000,Date.now()+30*60000)});
}
function offer(bid,j) {
  if (!bid.note) return null;
  try {
    const o=JSON.parse(bid.note);
    return o.expires>Date.now() && covered(read(j),o.start,o.end) ? o : null;
  } catch { return null; }
}
function publicOffer({key,mode,start,end,extra,expires}) {
  return {key,mode,start,end,extra,expires};
}
module.exports={ read, insurers, declare, covered, check, review, save, fits, encode, offer, publicOffer };
