const test = require('node:test');
const assert = require('node:assert/strict');
const IR = require('../src/lib/insuredReturn');
const {estimate} = require('../src/lib/roadDistance');
const day=86400000;
const start=new Date(Date.now()+day), end=new Date(+start+5*3600000);
const s={status:'verified',value:100000,limit:100000,damage:true,loss:true,reference:'TH-123',
  from:start.toISOString(),until:end.toISOString()};
const job={origin_lat:15.70,origin_lng:100.13,dest_lat:14.08,dest_lng:100.63,weight_tons:2,quote:{insuredReturn:s}};
const trip={lat:19.91,lng:99.84,deadline:{kind:'other',lat:13.75,lng:100.50},trip_mode:'empty',available_kg:2500,max_detour_km:20};
const match=(b,j=job)=>IR.fits(b,j,{capacity_ton:2.5},{start_at:start,finish_at:end},estimate);
test('Chiang Rai to Bangkok via Nakhon Sawan and Talad Thai',()=>{
  for(const trip_mode of ['empty','partial','regular','planned'])assert.ok(match({...trip,trip_mode}));
  assert.equal(match({...trip,available_kg:1999}),false);
  assert.equal(match({...trip,available_kg:3000}),false);
  assert.equal(match({...trip,lat:14.9}),false);
  assert.equal(match({...trip,max_detour_km:0}),false);
  assert.equal(match(trip,{...job,dest_lat:16}),false);
  assert.equal(match({...trip,deadline:undefined}),false);
});
test('vehicle cover alone, omissions, inadequate limit or partial time cover fail closed',()=>{
  assert.ok(IR.covered(s,start,end));
  for(const invalid of [{damage:false},{loss:false},{reference:''},{status:'pending'},{status:'revoked'},
    {limit:99999.99},{from:new Date(+start+1).toISOString()},{until:new Date(+end-1).toISOString()}]){
    assert.ok(!IR.covered({...s,...invalid},start,end));
  }
  assert.ok(!IR.covered(null,start,end));
});
test('serialized offers expire, omit GPS and become unusable after revocation',()=>{
  const note=IR.encode({vehicle:{carrier_vehicle_id:'v'},plan:{start,end},result:{pickup_by:start,checks:[],route_extra_km:4}},trip,'key');
  assert.ok(note.length<=300 && !note.includes('19.91'));
  const o=IR.offer({note},job);
  assert.equal(IR.publicOffer(o).vehicle,undefined);
  assert.equal(IR.offer({note:JSON.stringify({...o,expires:0})},job),null);
  assert.equal(IR.offer({note},{quote:{insuredReturn:{...s,status:'revoked'}}}),null);
});
