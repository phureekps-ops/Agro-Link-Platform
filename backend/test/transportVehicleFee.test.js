const test = require('node:test');
const assert = require('node:assert/strict');
const FP = require('../src/lib/freightPricing');
const pickup = {vehicle_class:'pickup',cargo_type:'vegetable_fruit',source_type:'direct'};
test('freight commissions use the agreed fare, independent of cargo cover', async () => {
  for (const [vehicle_class, pct] of Object.entries({motorcycle:10,car:10,suv:10,pickup:8,pickup_reefer:8,'6w':5,'6w_reefer':5,'10w':5,'10w_reefer':5,trailer:5})) {
    for (const tier of ['general','regular']) {
      const f = await FP.feeOfJob(null,{vehicle_class,source_type:'local',quote:{local_goods:true}},5000,null,tier);
      assert.equal(f.fee_percent,pct);
      assert.equal(f.fee_amount,50*pct);
    }
  }
  for (const trip of [{returnTrip:true},{quote:{insuredReturn:{value:100000}}}]) {
    assert.equal(FP.transportFee({...pickup,...trip},2500).fee_amount,125);
  }
  assert.equal(FP.transportFee({vehicle_class:'car'},10.05).fee_amount,1.01);
});
test('farm cargo requires a cage body for the discounted pickup rate', async () => {
  const c = {query: async()=>({rows:[{t:'regular'}]})};
  const result = await FP.feeBoth(c,pickup,5000,'carrier');
  assert.equal(result.fee.fee_amount,400);
  assert.equal(result.alternatives.cage.fee_amount,250);
  assert.equal(FP.transportFee({...pickup,cargo_type:'building'},5000,'cage').fee_percent,8);
  assert.equal(FP.transportFee({...pickup,source_type:'local',cargo_type:'rice_produce'},5000,'cage').fee_percent,5);
  assert.equal(FP.transportFee({...pickup,cargo_type:'seafood'},5000,'open').fee_percent,8);
});
