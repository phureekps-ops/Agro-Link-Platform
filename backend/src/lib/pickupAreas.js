// Keys mirror the internal codes in frontend/js/districts.js.
const districts = require('./pickupDistricts.json');
const { TH_PROVINCE_NAME } = require('./thProvinces');
const { fail } = require('./logisticsCommon');

function options(codes) {
  return Object.fromEntries(codes.filter(k => districts[k]).map(k => [TH_PROVINCE_NAME[k], districts[k]]));
}
function valid(province, code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(districts[province] || {}, code);
}
function selection(enabled, codes) {
  if (!Array.isArray(codes) || !codes.length || codes.length > 928 ||
      !codes.every(k => typeof k === 'string' && enabled.includes(k.slice(0,5)) && valid(k.slice(0,5), k))) {
    fail(400, 'invalid_input', { field: 'pickup_districts' });
  }
  return [...new Set(codes)];
}
async function setup(pool) {
  await pool.query(`ALTER TABLE IF EXISTS logistics.driver_presence
    ADD COLUMN IF NOT EXISTS pickup_districts text[] NOT NULL DEFAULT '{}'`);
}
module.exports = { options, valid, selection, setup, districts };
