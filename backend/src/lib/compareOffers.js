const M = require('./marketCore');
const FM = require('./family');
const { text, str, bad } = M;
const { TH_PROVINCE_NAME } = require('./thProvinces');

// One eligible offer per seller at the requested quantity.
module.exports = async function compareOffers(c,buyer,req) {
  const q=text(req.query.q,'q',2,80),unit=text(req.query.unit,'unit',1,30);
  const province=str(req.query.province)||null,qty=str(req.query.qty);
  if(province&&!TH_PROVINCE_NAME[province])bad('province');
  if(!/^\d{1,9}(?:\.\d{1,3})?$/.test(qty)||Number(qty)<=0)bad('qty');
  const groups=await M.buyerGroups(c,buyer);
  const rows=(await c.query(`WITH ranked AS (
    SELECT p.product_id,b.branch_id,p.name,b.name AS branch_name,o.org_name AS seller,b.province_code,
      price.unit_price,round(price.unit_price*$3::numeric,2) AS total,
      row_number() OVER(PARTITION BY p.org_id ORDER BY price.unit_price,p.product_id,b.branch_id) AS rank
    FROM market.product_branch pb JOIN market.product p USING(product_id)
    JOIN market.branch b ON b.branch_id=pb.branch_id AND b.org_id=p.org_id
    JOIN market.category k ON k.category_code=p.category_code JOIN identity.organization o ON o.org_id=p.org_id
    JOIN LATERAL (
      SELECT tier.unit_price FROM market.price_set ps
      JOIN LATERAL (SELECT unit_price FROM market.price_tier t WHERE t.price_set_id=ps.price_set_id
        AND t.min_qty<=$3::numeric ORDER BY t.min_qty DESC LIMIT 1) tier ON true
      WHERE ps.product_id=p.product_id AND (ps.branch_id IS NULL OR ps.branch_id=b.branch_id)
      AND ps.status='active' AND ps.valid @> now() AND (ps.audience='general' OR
        (ps.audience='group' AND ps.group_code=ANY($6::text[])) OR (ps.audience='contract' AND ps.buyer_org_id=$1))
      ORDER BY array_position(ARRAY['contract','group','general'],ps.audience), (ps.branch_id IS NULL),tier.unit_price LIMIT 1
    ) price ON true
    WHERE p.org_id IS DISTINCT FROM $1 AND b.kind='shop' AND strpos(lower(p.name),lower($2))>0 AND p.unit=$4
      AND ($5::text IS NULL OR b.province_code=$5 OR $5=ANY(b.service_provinces))
      AND $3::numeric>=pb.min_qty AND (pb.max_qty IS NULL OR $3::numeric<=pb.max_qty)
      AND mod($3::numeric-pb.min_qty,nullif(pb.step_qty,0))=0
      AND market.available(p.product_id,b.branch_id)>=$3::numeric AND cardinality(${M.BLOCK_SQL})=0 AND ${await FM.shown(c,buyer)}
    ) SELECT * FROM ranked WHERE rank=1 ORDER BY unit_price,product_id,branch_id LIMIT 3`,[buyer.type==='organization'?buyer.id:null,q,qty,unit,province,groups])).rows;
  return { items:rows.map(r=>({...r,province:TH_PROVINCE_NAME[r.province_code]})) };
};
