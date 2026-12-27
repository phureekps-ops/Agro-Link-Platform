const { txn, fail } = require('./logisticsCommon');
const { districts } = require('./pickupAreas');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const defaults = {
  motorcycle: [35,7,15,15,15,50], car: [70,10,100,30,30,50],
  suv: [100,12,200,30,30,100], pickup: [150,15,1000,30,30,100],
};
const key = 'local-goods-v1';
async function setup(pool) {
  const c=await pool.connect();
  try { await txn(c,async()=>{
    await c.query("SELECT pg_advisory_xact_lock(hashtext('local-goods-v1'))");
    await c.query(`CREATE TABLE IF NOT EXISTS logistics.local_tariff_request(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), province text NOT NULL, district text NOT NULL,
      vehicle text NOT NULL, config jsonb NOT NULL, org_id uuid NOT NULL,
      state text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now(),
      reviewed_by text, reviewed_at timestamptz)`);
    await c.query(`CREATE UNIQUE INDEX IF NOT EXISTS local_tariff_live ON logistics.local_tariff_request(province,district,vehicle) WHERE state='approved'`);
    await c.query(`CREATE TABLE IF NOT EXISTS logistics.local_tariff_limits(vehicle text PRIMARY KEY, limits jsonb NOT NULL, changed_by text NOT NULL)`);
    await c.query(`GRANT SELECT,INSERT,UPDATE ON logistics.local_tariff_request,logistics.local_tariff_limits TO agrolink_app`);
    // Scope this version to local jobs only. Never replace the global transport policy.
    await c.query(`INSERT INTO provincial.share_policy(revenue_type,version_no,mode,buyer_percent,seller_percent,reward_percent,marketing_percent,effective_from,active,created_by,note)
      SELECT 'transport_fee',1+COALESCE((SELECT max(version_no) FROM provincial.share_policy WHERE revenue_type='transport_fee'),0),
      'legs',35,20,5,5,date_trunc('month',now() AT TIME ZONE 'Asia/Bangkok')::date,false,'local-goods-v1','เฉพาะงานรับส่งของในจังหวัด'
      WHERE NOT EXISTS(SELECT 1 FROM provincial.share_policy WHERE created_by='local-goods-v1' AND revenue_type='transport_fee')`);
    for(const [vehicle,[base,km,kg,wait,stop,help]] of Object.entries(defaults)){
      await c.query(`INSERT INTO logistics.local_rate(wheel_class,service_type,base_satang,included_km,per_km_satang,max_kg,wait_free_min,wait_satang,stop_satang,help_satang,effective_from,created_by)
        SELECT $1,s,$2,3,$3,$4,15,$5,$6,$7,(now() AT TIME ZONE 'Asia/Bangkok')::date,$8
        FROM unnest(ARRAY['local','express']) s WHERE NOT EXISTS(
          SELECT 1 FROM logistics.local_rate WHERE wheel_class=$1 AND service_type=s AND created_by=$8)`,
        [vehicle,base*100,km*100,kg,wait*100,stop*100,help*100,key]);
    }
  }); } finally { c.release(); }
}
const limits={minBase:1,maxBase:100000,minKm:0,maxKm:1000};
function validate(vehicle,config,bounds=limits){
  const n=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
  if(!Object.hasOwn(defaults,vehicle)||!config||typeof config.enabled!=='boolean'||
    !n(config.base,bounds.minBase,bounds.maxBase)||!n(config.km,bounds.minKm,bounds.maxKm)||
    !n(config.stop,0,100000)||!n(config.wait,0,10000)||!n(config.help,0,100000)||
    ![config.start,config.end].every(t=>typeof t==='string'&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(t)))
    fail(400,'invalid_tariff');
}
function apply(rate,config,at){
  const time=new Date(at.getTime()+7*3600000).toISOString().slice(11,16);
  if(config){
    const {start,end,enabled,base,km,wait,stop,help}=config;
    if(!enabled || (start<end ? time<start||time>=end : start>end && time<start&&time>=end))return null;
    rate={...rate,base_satang:base*100,per_km_satang:km*100,wait_satang:wait*100,stop_satang:stop*100,help_satang:help*100};
  }
  return {...rate,local_goods:true,night:time>='22:00'||time<'05:00'};
}
async function resolve(c,rate,province,district,at){
  if(rate?.created_by!==key)return rate;
  const selected=(await c.query(`SELECT config FROM logistics.local_tariff_request
    WHERE state='approved' AND province=$1 AND district IN ('',$2) AND vehicle=$3 ORDER BY district DESC LIMIT 1`,
    [province,district,rate.wheel_class])).rows[0];
  return apply(rate,selected?.config,at);
}
module.exports={setup,defaults,limits,validate,resolve,apply,districts,TH_PROVINCE_NAME};
