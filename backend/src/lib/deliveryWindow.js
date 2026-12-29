// Only server-issued quotes can set a delivery promise. All instants are UTC.
const {fail}=require('./logisticsCommon');
const minute=60000;
function check(w,pickup,road,handling){
  if(!w)return;
  const from=Date.parse(w.from),to=Date.parse(w.to);
  const earliest=Math.max(Date.now(),+new Date(pickup))+(Number(handling)+Math.max(5,Number(road)||0))*minute;
  if(!Number.isFinite(from)||!Number.isFinite(to)||from<+new Date(pickup)||from>=to||to<earliest)
    fail(400,'invalid_delivery_window');
}
function apply(x,b,s,road){
  const mode=b.delivery_mode??'standard';
  if(!['standard','shared','urgent'].includes(mode))fail(400,'invalid_delivery_mode');
  x.delivery_mode=mode;
  if(mode==='urgent')x.share_ok=false;
  if(mode!=='shared')return;
  if(!s.along_open||s.along_max_jobs<2||x.temp_min_c!==null||x.drops.length!==1||!x.share_ok)fail(409,'sharing_unavailable');
  const w=b.delivery_window;
  if(!w||![w.from,w.to].every(v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\+07:00$/.test(v)))fail(400,'invalid_delivery_window');
  check(w,x.pickup_at,road.duration_min,s.handling_minutes);
  if(Date.parse(w.to)>Date.now()+(Number(s.schedule_max_days)+1)*86400000)fail(400,'invalid_delivery_window');
  x.delivery_window={from:new Date(w.from).toISOString(),to:new Date(w.to).toISOString()};
}
function label(w){
  const fmt=t=>new Date(t).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  return fmt(w.from)+' – '+fmt(w.to)+' น.';
}
module.exports={check,apply,label};
